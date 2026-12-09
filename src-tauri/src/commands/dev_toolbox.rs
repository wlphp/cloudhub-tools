use crate::core::{
    crypto::{decrypt_secret, encrypt_secret},
    database::open_db,
    error::PlatformResult,
};
use aes::{
    cipher::{consts::U16, Block as CipherBlock, BlockDecrypt, BlockEncrypt, BlockSizeUser, KeyInit},
    Aes128, Aes192, Aes256,
};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use hmac::{Hmac, Mac};
use md5::{Digest as _, Md5};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use sha2::{Sha256, Sha512};
use zeroize::Zeroizing;

type HmacSha256 = Hmac<Sha256>;

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS dev_toolbox_aes_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    remark TEXT NOT NULL,
    algorithm TEXT NOT NULL DEFAULT 'aes-128-cbc',
    key_encoding TEXT NOT NULL DEFAULT 'hex',
    key_ciphertext TEXT NOT NULL,
    iv_encoding TEXT NOT NULL DEFAULT 'hex',
    iv_ciphertext TEXT NOT NULL DEFAULT '',
    output_format TEXT NOT NULL DEFAULT 'hex_upper',
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxAesKeySummary {
    pub id: i64,
    pub remark: String,
    pub algorithm: String,
    pub key_encoding: String,
    pub key_preview: String,
    pub iv_encoding: String,
    pub iv_preview: String,
    pub has_iv: bool,
    pub output_format: String,
    pub is_default: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxAesKeySecret {
    pub key: String,
    pub iv: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxAesKeyInput {
    pub id: Option<i64>,
    pub remark: String,
    pub algorithm: String,
    pub key_encoding: String,
    pub key: Option<String>,
    pub iv_encoding: String,
    pub iv: Option<String>,
    pub clear_iv: Option<bool>,
    pub output_format: String,
    pub is_default: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxTransformLine {
    pub line: usize,
    pub input: String,
    pub output: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxAesTransformResult {
    pub output: String,
    pub format: String,
    pub lines: Vec<DevToolboxTransformLine>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxHashLine {
    pub line: usize,
    pub input: String,
    pub lower32: String,
    pub upper32: String,
    pub lower16: String,
    pub upper16: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxHashResult {
    pub lower: String,
    pub upper: String,
    pub lower16: String,
    pub upper16: String,
    pub lines: Vec<DevToolboxHashLine>,
}

fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(SCHEMA)
        .map_err(|_| "初始化编程工具箱数据表失败".to_string())
}

fn now_ts() -> i64 {
    chrono::Utc::now().timestamp()
}

fn mask_preview(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "全零 IV（16 字节 0x00）".to_string();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "*".repeat(chars.len());
    }
    let head: String = chars.iter().take(4).collect();
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}••••{tail}")
}

fn normalize_algorithm(value: &str) -> Result<&'static str, String> {
    match value.trim().to_ascii_lowercase().as_str() {
        "aes-128-cbc" => Ok("aes-128-cbc"),
        "aes-192-cbc" => Ok("aes-192-cbc"),
        "aes-256-cbc" => Ok("aes-256-cbc"),
        _ => Err("不支持的 AES 算法，请选择 AES-128-CBC、AES-192-CBC 或 AES-256-CBC".into()),
    }
}

fn normalize_encoding(value: &str) -> Result<&'static str, String> {
    match value.trim().to_ascii_lowercase().as_str() {
        "hex" => Ok("hex"),
        "utf8" | "utf-8" => Ok("utf8"),
        _ => Err("不支持的密钥编码，请选择 Hex 或 UTF-8".into()),
    }
}

fn normalize_output_format(value: &str) -> Result<&'static str, String> {
    match value.trim().to_ascii_lowercase().as_str() {
        "hex_upper" => Ok("hex_upper"),
        "hex_lower" => Ok("hex_lower"),
        "base64" => Ok("base64"),
        _ => Err("不支持的输出格式，请选择大写 Hex、小写 Hex 或 Base64".into()),
    }
}

fn expected_key_len(algorithm: &str) -> usize {
    match algorithm {
        "aes-128-cbc" => 16,
        "aes-192-cbc" => 24,
        "aes-256-cbc" => 32,
        _ => 16,
    }
}

fn decode_key_material(raw: &str, encoding: &str, expected_len: usize, label: &str) -> Result<Zeroizing<Vec<u8>>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{label} 不能为空"));
    }
    let bytes = match encoding {
        "hex" => {
            let compact: String = trimmed.chars().filter(|ch| !ch.is_whitespace()).collect();
            hex::decode(&compact).map_err(|_| format!("{label} 不是有效的十六进制字符串"))?
        }
        "utf8" => trimmed.as_bytes().to_vec(),
        _ => return Err(format!("不支持的 {label} 编码")),
    };
    if bytes.len() != expected_len {
        let hex_len = expected_len * 2;
        return Err(format!(
            "{label} 长度不匹配：当前为 {} 字节，需要 {} 字节（{} 位 Hex 或 {} 字节 UTF-8）",
            bytes.len(),
            expected_len,
            hex_len,
            expected_len
        ));
    }
    Ok(Zeroizing::new(bytes))
}

fn decode_iv_material(raw: &str, encoding: &str) -> Result<Zeroizing<[u8; 16]>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Zeroizing::new([0u8; 16]));
    }
    let vec = decode_key_material(trimmed, encoding, 16, "IV 偏移量")?;
    let mut out = [0u8; 16];
    out.copy_from_slice(&vec);
    Ok(Zeroizing::new(out))
}

fn pkcs7_pad(data: &[u8]) -> Vec<u8> {
    let rem = data.len() % 16;
    let pad = 16 - rem;
    let mut out = Vec::with_capacity(data.len() + pad);
    out.extend_from_slice(data);
    out.resize(data.len() + pad, pad as u8);
    out
}

fn pkcs7_unpad(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.is_empty() || data.len() % 16 != 0 {
        return Err("密文长度不是 16 字节的整数倍，解密失败".into());
    }
    let pad = *data.last().unwrap_or(&0) as usize;
    if pad == 0 || pad > 16 || pad > data.len() {
        return Err("PKCS#7 填充校验失败，请检查密钥、IV 或密文是否正确".into());
    }
    if !data[data.len() - pad..].iter().all(|&b| b as usize == pad) {
        return Err("PKCS#7 填充校验失败，请检查密钥、IV 或密文是否正确".into());
    }
    Ok(data[..data.len() - pad].to_vec())
}

fn cbc_encrypt_blocks<C>(cipher: &C, iv: &[u8; 16], plain: &[u8]) -> Vec<u8>
where
    C: BlockEncrypt + BlockSizeUser<BlockSize = U16>,
{
    let padded = pkcs7_pad(plain);
    let mut out = Vec::with_capacity(padded.len());
    let mut prev = *iv;
    for chunk in padded.chunks_exact(16) {
        let mut block = CipherBlock::<C>::default();
        for i in 0..16 {
            block[i] = chunk[i] ^ prev[i];
        }
        cipher.encrypt_block(&mut block);
        let encrypted: [u8; 16] = block.into();
        out.extend_from_slice(&encrypted);
        prev = encrypted;
    }
    out
}

fn cbc_decrypt_blocks<C>(cipher: &C, iv: &[u8; 16], cipher_bytes: &[u8]) -> Result<Vec<u8>, String>
where
    C: BlockDecrypt + BlockSizeUser<BlockSize = U16>,
{
    if cipher_bytes.is_empty() || cipher_bytes.len() % 16 != 0 {
        return Err("密文长度不是 16 字节的整数倍，无法执行 CBC 解密".into());
    }
    let mut out = Vec::with_capacity(cipher_bytes.len());
    let mut prev = *iv;
    for chunk in cipher_bytes.chunks_exact(16) {
        let mut block = CipherBlock::<C>::clone_from_slice(chunk);
        cipher.decrypt_block(&mut block);
        let decrypted: [u8; 16] = block.into();
        for i in 0..16 {
            out.push(decrypted[i] ^ prev[i]);
        }
        prev.copy_from_slice(chunk);
    }
    pkcs7_unpad(&out)
}

fn aes_cbc_encrypt(algorithm: &str, key: &[u8], iv: &[u8; 16], plain: &[u8]) -> Result<Vec<u8>, String> {
    match algorithm {
        "aes-128-cbc" => {
            let cipher = Aes128::new_from_slice(key).map_err(|_| "AES-128 密钥无效".to_string())?;
            Ok(cbc_encrypt_blocks(&cipher, iv, plain))
        }
        "aes-192-cbc" => {
            let cipher = Aes192::new_from_slice(key).map_err(|_| "AES-192 密钥无效".to_string())?;
            Ok(cbc_encrypt_blocks(&cipher, iv, plain))
        }
        "aes-256-cbc" => {
            let cipher = Aes256::new_from_slice(key).map_err(|_| "AES-256 密钥无效".to_string())?;
            Ok(cbc_encrypt_blocks(&cipher, iv, plain))
        }
        _ => Err("不支持的 AES 算法".into()),
    }
}

fn aes_cbc_decrypt(algorithm: &str, key: &[u8], iv: &[u8; 16], cipher_bytes: &[u8]) -> Result<Vec<u8>, String> {
    match algorithm {
        "aes-128-cbc" => {
            let cipher = Aes128::new_from_slice(key).map_err(|_| "AES-128 密钥无效".to_string())?;
            cbc_decrypt_blocks(&cipher, iv, cipher_bytes)
        }
        "aes-192-cbc" => {
            let cipher = Aes192::new_from_slice(key).map_err(|_| "AES-192 密钥无效".to_string())?;
            cbc_decrypt_blocks(&cipher, iv, cipher_bytes)
        }
        "aes-256-cbc" => {
            let cipher = Aes256::new_from_slice(key).map_err(|_| "AES-256 密钥无效".to_string())?;
            cbc_decrypt_blocks(&cipher, iv, cipher_bytes)
        }
        _ => Err("不支持的 AES 算法".into()),
    }
}

fn encode_ciphertext(bytes: &[u8], format: &str) -> String {
    match format {
        "hex_lower" => hex::encode(bytes),
        "base64" => BASE64_STANDARD.encode(bytes),
        _ => hex::encode_upper(bytes),
    }
}

fn decode_ciphertext(raw: &str, format: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("密文不能为空".into());
    }
    match format {
        "hex_upper" | "hex_lower" => {
            let compact: String = trimmed.chars().filter(|ch| !ch.is_whitespace()).collect();
            hex::decode(&compact).map_err(|_| "密文不是有效的十六进制字符串".into())
        }
        "base64" => BASE64_STANDARD
            .decode(trimmed)
            .map_err(|_| "密文不是有效的 Base64 字符串".into()),
        _ => Err("不支持的密文格式".into()),
    }
}

fn list_keys_with_conn(conn: &Connection) -> Result<Vec<DevToolboxAesKeySummary>, String> {
    ensure_schema(conn)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, remark, algorithm, key_encoding, key_ciphertext, iv_encoding, iv_ciphertext, output_format, is_default, updated_at
             FROM dev_toolbox_aes_keys
             ORDER BY is_default DESC, updated_at DESC, id DESC",
        )
        .map_err(|_| "读取编程工具箱秘钥列表失败".to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, i64>(8)? != 0,
                row.get::<_, i64>(9)?,
            ))
        })
        .map_err(|_| "查询编程工具箱秘钥列表失败".to_string())?;

    let mut items = Vec::new();
    for item in rows {
        let (id, remark, algorithm, key_encoding, key_ct, iv_encoding, iv_ct, output_format, is_default, updated_at) =
            item.map_err(|_| "解析秘钥列表行失败".to_string())?;
        let key_plain = Zeroizing::new(decrypt_secret(&key_ct).unwrap_or_default());
        let iv_plain = if iv_ct.is_empty() {
            Zeroizing::new(String::new())
        } else {
            Zeroizing::new(decrypt_secret(&iv_ct).unwrap_or_default())
        };
        items.push(DevToolboxAesKeySummary {
            id,
            remark,
            algorithm,
            key_encoding,
            key_preview: mask_preview(&key_plain),
            iv_encoding,
            iv_preview: mask_preview(&iv_plain),
            has_iv: !iv_plain.trim().is_empty(),
            output_format,
            is_default,
            updated_at,
        });
    }
    Ok(items)
}

#[tauri::command]
pub(crate) fn dev_toolbox_aes_keys_list() -> PlatformResult<Vec<DevToolboxAesKeySummary>> {
    let conn = open_db()?;
    Ok(list_keys_with_conn(&conn)?)
}

#[tauri::command]
pub(crate) fn dev_toolbox_aes_key_reveal(id: i64) -> PlatformResult<DevToolboxAesKeySecret> {
    let conn = open_db()?;
    ensure_schema(&conn)?;
    let row: Option<(String, String)> = conn
        .query_row(
            "SELECT key_ciphertext, iv_ciphertext FROM dev_toolbox_aes_keys WHERE id = ?1",
            params![id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|_| "读取秘钥详情失败".to_string())?;
    let (key_ct, iv_ct) = row.ok_or_else(|| "未找到对应的秘钥配置".to_string())?;
    let key = decrypt_secret(&key_ct)?;
    let iv = if iv_ct.is_empty() {
        String::new()
    } else {
        decrypt_secret(&iv_ct)?
    };
    Ok(DevToolboxAesKeySecret { key, iv })
}

#[tauri::command]
pub(crate) fn dev_toolbox_aes_key_save(input: DevToolboxAesKeyInput) -> PlatformResult<Vec<DevToolboxAesKeySummary>> {
    let remark = input.remark.trim().to_string();
    if remark.is_empty() {
        return Err("请填写秘钥备注名称".into());
    }
    if remark.chars().count() > 64 {
        return Err("秘钥备注名称不能超过 64 个字符".into());
    }
    let algorithm = normalize_algorithm(&input.algorithm)?;
    let key_encoding = normalize_encoding(&input.key_encoding)?;
    let iv_encoding = normalize_encoding(&input.iv_encoding)?;
    let output_format = normalize_output_format(&input.output_format)?;

    let mut conn = open_db()?;
    ensure_schema(&conn)?;
    let now = now_ts();
    let expected_len = expected_key_len(algorithm);

    let key_ciphertext = match input.key.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw_key) => {
            let _ = decode_key_material(raw_key, key_encoding, expected_len, "秘钥 Key")?;
            encrypt_secret(raw_key)?
        }
        None => {
            let id = input.id.ok_or_else(|| "请填写秘钥 Key".to_string())?;
            let existing: String = conn
                .query_row(
                    "SELECT key_ciphertext FROM dev_toolbox_aes_keys WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|_| "读取原秘钥失败".to_string())?
                .ok_or_else(|| "未找到要编辑的秘钥配置".to_string())?;
            let plain = Zeroizing::new(decrypt_secret(&existing)?);
            let _ = decode_key_material(&plain, key_encoding, expected_len, "秘钥 Key")?;
            existing
        }
    };

    let iv_ciphertext = if input.clear_iv.unwrap_or(false) {
        String::new()
    } else {
        match input.iv.as_deref().map(str::trim) {
            Some("") => {
                if input.id.is_some() && input.iv.is_some() {
                    String::new()
                } else {
                    String::new()
                }
            }
            Some(raw_iv) => {
                let _ = decode_iv_material(raw_iv, iv_encoding)?;
                encrypt_secret(raw_iv)?
            }
            None => {
                if let Some(id) = input.id {
                    let existing_iv: String = conn
                        .query_row(
                            "SELECT iv_ciphertext FROM dev_toolbox_aes_keys WHERE id = ?1",
                            params![id],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(|_| "读取原 IV 失败".to_string())?
                        .unwrap_or_default();
                    if !existing_iv.is_empty() {
                        let plain_iv = Zeroizing::new(decrypt_secret(&existing_iv)?);
                        let _ = decode_iv_material(&plain_iv, iv_encoding)?;
                    }
                    existing_iv
                } else {
                    String::new()
                }
            }
        }
    };

    let tx = conn.transaction().map_err(|_| "开启秘钥保存事务失败".to_string())?;
    let total: i64 = tx
        .query_row("SELECT COUNT(*) FROM dev_toolbox_aes_keys", [], |r| r.get(0))
        .unwrap_or(0);
    let make_default = input.is_default.unwrap_or(false) || (input.id.is_none() && total == 0);
    if make_default {
        tx.execute("UPDATE dev_toolbox_aes_keys SET is_default = 0", [])
            .map_err(|_| "更新默认秘钥状态失败".to_string())?;
    }

    if let Some(id) = input.id {
        let updated = tx
            .execute(
                "UPDATE dev_toolbox_aes_keys
                 SET remark = ?1, algorithm = ?2, key_encoding = ?3, key_ciphertext = ?4,
                     iv_encoding = ?5, iv_ciphertext = ?6, output_format = ?7,
                     is_default = CASE WHEN ?8 = 1 THEN 1 ELSE is_default END,
                     updated_at = ?9
                 WHERE id = ?10",
                params![
                    remark,
                    algorithm,
                    key_encoding,
                    key_ciphertext,
                    iv_encoding,
                    iv_ciphertext,
                    output_format,
                    if make_default { 1 } else { 0 },
                    now,
                    id,
                ],
            )
            .map_err(|_| "更新秘钥配置失败".to_string())?;
        if updated == 0 {
            return Err("未找到要更新的秘钥配置".into());
        }
    } else {
        tx.execute(
            "INSERT INTO dev_toolbox_aes_keys (remark, algorithm, key_encoding, key_ciphertext, iv_encoding, iv_ciphertext, output_format, is_default, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                remark,
                algorithm,
                key_encoding,
                key_ciphertext,
                iv_encoding,
                iv_ciphertext,
                output_format,
                if make_default { 1 } else { 0 },
                now,
                now,
            ],
        )
        .map_err(|_| "保存秘钥配置失败".to_string())?;
    }

    tx.commit().map_err(|_| "提交秘钥保存事务失败".to_string())?;
    Ok(list_keys_with_conn(&conn)?)
}

#[tauri::command]
pub(crate) fn dev_toolbox_aes_key_delete(id: i64) -> PlatformResult<Vec<DevToolboxAesKeySummary>> {
    let conn = open_db()?;
    ensure_schema(&conn)?;
    let was_default: Option<i64> = conn
        .query_row(
            "SELECT is_default FROM dev_toolbox_aes_keys WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| "读取秘钥状态失败".to_string())?;
    let was_default = was_default.ok_or_else(|| "未找到要删除的秘钥配置".to_string())? != 0;
    conn.execute("DELETE FROM dev_toolbox_aes_keys WHERE id = ?1", params![id])
        .map_err(|_| "删除秘钥配置失败".to_string())?;
    if was_default {
        conn.execute(
            "UPDATE dev_toolbox_aes_keys SET is_default = 1 WHERE id = (SELECT id FROM dev_toolbox_aes_keys ORDER BY updated_at DESC, id DESC LIMIT 1)",
            [],
        )
        .map_err(|_| "重新指派默认秘钥失败".to_string())?;
    }
    Ok(list_keys_with_conn(&conn)?)
}

#[tauri::command]
pub(crate) fn dev_toolbox_aes_key_set_default(id: i64) -> PlatformResult<Vec<DevToolboxAesKeySummary>> {
    let mut conn = open_db()?;
    ensure_schema(&conn)?;
    let tx = conn.transaction().map_err(|_| "开启事务失败".to_string())?;
    tx.execute("UPDATE dev_toolbox_aes_keys SET is_default = 0", [])
        .map_err(|_| "重置默认秘钥失败".to_string())?;
    let changed = tx
        .execute("UPDATE dev_toolbox_aes_keys SET is_default = 1 WHERE id = ?1", params![id])
        .map_err(|_| "设置默认秘钥失败".to_string())?;
    if changed == 0 {
        return Err("未找到对应的秘钥配置".into());
    }
    tx.commit().map_err(|_| "提交事务失败".to_string())?;
    Ok(list_keys_with_conn(&conn)?)
}

fn transform_single(
    algorithm: &str,
    key: &[u8],
    iv: &[u8; 16],
    format: &str,
    mode: &str,
    text: &str,
) -> Result<String, String> {
    match mode {
        "encrypt" => {
            let encrypted = aes_cbc_encrypt(algorithm, key, iv, text.as_bytes())?;
            Ok(encode_ciphertext(&encrypted, format))
        }
        "decrypt" => {
            let cipher_bytes = decode_ciphertext(text, format)?;
            let plain_bytes = aes_cbc_decrypt(algorithm, key, iv, &cipher_bytes)?;
            String::from_utf8(plain_bytes)
                .map_err(|_| "解密后的字节不是有效的 UTF-8 文本，请检查密钥、IV 或密文格式".to_string())
        }
        _ => Err("不支持的操作模式，请选择加密或解密".into()),
    }
}

#[tauri::command]
pub(crate) fn dev_toolbox_aes_transform(
    key_id: i64,
    mode: String,
    input: String,
    batch: Option<bool>,
    format_override: Option<String>,
) -> PlatformResult<DevToolboxAesTransformResult> {
    let conn = open_db()?;
    ensure_schema(&conn)?;
    let row: Option<(String, String, String, String, String, String)> = conn
        .query_row(
            "SELECT algorithm, key_encoding, key_ciphertext, iv_encoding, iv_ciphertext, output_format
             FROM dev_toolbox_aes_keys WHERE id = ?1",
            params![key_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .optional()
        .map_err(|_| "读取秘钥配置失败".to_string())?;
    let (algorithm, key_encoding, key_ct, iv_encoding, iv_ct, default_format) =
        row.ok_or_else(|| "所选秘钥不存在，请重新选择".to_string())?;

    let format = match format_override.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(custom) => normalize_output_format(custom)?,
        None => normalize_output_format(&default_format)?,
    };
    let mode_norm = match mode.trim().to_ascii_lowercase().as_str() {
        "encrypt" => "encrypt",
        "decrypt" => "decrypt",
        _ => return Err("不支持的加解密模式".into()),
    };

    let key_plain = Zeroizing::new(decrypt_secret(&key_ct)?);
    let iv_plain = if iv_ct.is_empty() {
        Zeroizing::new(String::new())
    } else {
        Zeroizing::new(decrypt_secret(&iv_ct)?)
    };
    let key_bytes = decode_key_material(&key_plain, &key_encoding, expected_key_len(&algorithm), "秘钥 Key")?;
    let iv_bytes = decode_iv_material(&iv_plain, &iv_encoding)?;

    if batch.unwrap_or(false) {
        let mut lines = Vec::new();
        let mut joined = Vec::new();
        for (idx, raw_line) in input.lines().enumerate() {
            let line_trimmed = raw_line.trim_end_matches('\r');
            if line_trimmed.is_empty() {
                lines.push(DevToolboxTransformLine {
                    line: idx + 1,
                    input: String::new(),
                    output: String::new(),
                    error: None,
                });
                joined.push(String::new());
                continue;
            }
            match transform_single(&algorithm, &key_bytes, &iv_bytes, format, mode_norm, line_trimmed) {
                Ok(out) => {
                    joined.push(out.clone());
                    lines.push(DevToolboxTransformLine {
                        line: idx + 1,
                        input: line_trimmed.to_string(),
                        output: out,
                        error: None,
                    });
                }
                Err(err) => {
                    joined.push(format!("[错误] {err}"));
                    lines.push(DevToolboxTransformLine {
                        line: idx + 1,
                        input: line_trimmed.to_string(),
                        output: String::new(),
                        error: Some(err),
                    });
                }
            }
        }
        return Ok(DevToolboxAesTransformResult {
            output: joined.join("\n"),
            format: format.to_string(),
            lines,
        });
    }

    let output = transform_single(&algorithm, &key_bytes, &iv_bytes, format, mode_norm, &input)?;
    Ok(DevToolboxAesTransformResult {
        output,
        format: format.to_string(),
        lines: Vec::new(),
    })
}

fn compute_hash_hex(algorithm: &str, payload: &[u8], hmac_key: Option<&[u8]>) -> Result<String, String> {
    match algorithm {
        "md5" => {
            let mut hasher = Md5::new();
            hasher.update(payload);
            Ok(hex::encode(hasher.finalize()))
        }
        "sha1" => {
            let mut hasher = Sha1::new();
            hasher.update(payload);
            Ok(hex::encode(hasher.finalize()))
        }
        "sha256" => {
            let mut hasher = Sha256::new();
            hasher.update(payload);
            Ok(hex::encode(hasher.finalize()))
        }
        "sha512" => {
            let mut hasher = Sha512::new();
            hasher.update(payload);
            Ok(hex::encode(hasher.finalize()))
        }
        "hmac-sha256" => {
            let key = hmac_key.unwrap_or(&[]);
            let mut mac = <HmacSha256 as Mac>::new_from_slice(key)
                .map_err(|_| "HMAC-SHA256 密钥初始化失败".to_string())?;
            mac.update(payload);
            Ok(hex::encode(mac.finalize().into_bytes()))
        }
        _ => Err("不支持的摘要算法".into()),
    }
}

fn compute_salted_digest(algorithm: &str, input: &str, salt: &str, salt_mode: &str) -> Result<String, String> {
    if algorithm == "hmac-sha256" {
        return compute_hash_hex("hmac-sha256", input.as_bytes(), Some(salt.as_bytes()));
    }
    match salt_mode {
        "none" => compute_hash_hex(algorithm, input.as_bytes(), None),
        "suffix" => {
            let combined = format!("{input}{salt}");
            compute_hash_hex(algorithm, combined.as_bytes(), None)
        }
        "prefix" => {
            let combined = format!("{salt}{input}");
            compute_hash_hex(algorithm, combined.as_bytes(), None)
        }
        "double_suffix" => {
            let first = compute_hash_hex(algorithm, input.as_bytes(), None)?;
            let combined = format!("{first}{salt}");
            compute_hash_hex(algorithm, combined.as_bytes(), None)
        }
        _ => Err("不支持的加盐拼接方式".into()),
    }
}

fn slice_16(hex32_or_more: &str) -> String {
    if hex32_or_more.len() >= 24 {
        hex32_or_more[8..24].to_string()
    } else {
        hex32_or_more.to_string()
    }
}

#[tauri::command]
pub(crate) fn dev_toolbox_hash_digest(
    algorithm: String,
    input: String,
    salt: Option<String>,
    salt_mode: Option<String>,
    batch: Option<bool>,
) -> PlatformResult<DevToolboxHashResult> {
    let algo = match algorithm.trim().to_ascii_lowercase().as_str() {
        "md5" => "md5",
        "sha1" => "sha1",
        "sha256" => "sha256",
        "sha512" => "sha512",
        "hmac-sha256" => "hmac-sha256",
        _ => return Err("不支持的摘要算法".into()),
    };
    let salt_value = salt.unwrap_or_default();
    let mode = match salt_mode.as_deref().unwrap_or("none").trim().to_ascii_lowercase().as_str() {
        "none" => "none",
        "suffix" => "suffix",
        "prefix" => "prefix",
        "double_suffix" => "double_suffix",
        _ => return Err("不支持的加盐模式".into()),
    };

    if batch.unwrap_or(false) {
        let mut lines = Vec::new();
        for (idx, raw_line) in input.lines().enumerate() {
            let text = raw_line.trim_end_matches('\r');
            if text.is_empty() {
                continue;
            }
            let lower = compute_salted_digest(algo, text, &salt_value, mode)?;
            let upper = lower.to_ascii_uppercase();
            let lower16 = slice_16(&lower);
            let upper16 = lower16.to_ascii_uppercase();
            lines.push(DevToolboxHashLine {
                line: idx + 1,
                input: text.to_string(),
                lower32: lower,
                upper32: upper,
                lower16,
                upper16,
            });
        }
        let joined_lower = lines.iter().map(|item| item.lower32.as_str()).collect::<Vec<_>>().join("\n");
        let joined_upper = lines.iter().map(|item| item.upper32.as_str()).collect::<Vec<_>>().join("\n");
        return Ok(DevToolboxHashResult {
            lower: joined_lower,
            upper: joined_upper,
            lower16: lines.first().map(|item| item.lower16.clone()).unwrap_or_default(),
            upper16: lines.first().map(|item| item.upper16.clone()).unwrap_or_default(),
            lines,
        });
    }

    let lower = compute_salted_digest(algo, &input, &salt_value, mode)?;
    let upper = lower.to_ascii_uppercase();
    let lower16 = slice_16(&lower);
    let upper16 = lower16.to_ascii_uppercase();
    Ok(DevToolboxHashResult {
        lower,
        upper,
        lower16,
        upper16,
        lines: Vec::new(),
    })
}

#[tauri::command]
pub(crate) fn dev_toolbox_export_plain_json_file(
    filename: String,
    content: String,
) -> PlatformResult<String> {
    let trimmed = filename.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err("导出文件名无效".into());
    }
    let base = dirs::home_dir()
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from(".")));
    let desktop = dirs::desktop_dir().unwrap_or_else(|| base.join("Desktop"));
    let dir = if desktop.exists() { desktop } else { base };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(trimmed);
    std::fs::write(&path, content.as_bytes()).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aes_128_cbc_hex_upper_roundtrip() {
        let key = hex::decode("00112233445566778899aabbccddeeff").unwrap();
        let iv: [u8; 16] = hex::decode("ffeeddccbbaa99887766554433221100")
            .unwrap()
            .try_into()
            .unwrap();
        let plain = "88886666";
        let encrypted = aes_cbc_encrypt("aes-128-cbc", &key, &iv, plain.as_bytes()).unwrap();
        let hex_upper = encode_ciphertext(&encrypted, "hex_upper");
        assert_eq!(hex_upper, hex_upper.to_ascii_uppercase());
        let decoded = decode_ciphertext(&hex_upper, "hex_upper").unwrap();
        let decrypted = aes_cbc_decrypt("aes-128-cbc", &key, &iv, &decoded).unwrap();
        assert_eq!(String::from_utf8(decrypted).unwrap(), plain);
    }

    #[test]
    fn md5_and_salted_digest_match_standard() {
        let plain_md5 = compute_salted_digest("md5", "123456", "", "none").unwrap();
        assert_eq!(plain_md5, "e10adc3949ba59abbe56e057f20f883e");

        let suffix_md5 = compute_salted_digest("md5", "123456", "salt!", "suffix").unwrap();
        let expected_suffix = compute_hash_hex("md5", b"123456salt!", None).unwrap();
        assert_eq!(suffix_md5, expected_suffix);

        let hmac = compute_salted_digest("hmac-sha256", "hello", "secret", "none").unwrap();
        assert_eq!(hmac.len(), 64);
    }
}
