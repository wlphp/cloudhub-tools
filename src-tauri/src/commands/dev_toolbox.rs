use crate::core::{
    crypto::{decrypt_secret, encrypt_secret},
    database::open_db,
    error::PlatformResult,
};
use aes::{
    cipher::{consts::U16, Block as CipherBlock, BlockDecrypt, BlockEncrypt, BlockSizeUser, KeyInit},
    Aes128, Aes192, Aes256,
};
use aes_gcm::{aead::Aead, Aes128Gcm, Aes256Gcm, Nonce};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use hmac::{Hmac, Mac};
use md5::{Digest as _, Md5};
use ring::{
    rand::SystemRandom,
    signature::{
        EcdsaKeyPair, Ed25519KeyPair, KeyPair, UnparsedPublicKey,
        ECDSA_P256_SHA256_ASN1, ECDSA_P256_SHA256_ASN1_SIGNING,
        ECDSA_P256_SHA256_FIXED, ECDSA_P256_SHA256_FIXED_SIGNING,
        ECDSA_P384_SHA384_ASN1, ECDSA_P384_SHA384_ASN1_SIGNING,
        ECDSA_P384_SHA384_FIXED, ECDSA_P384_SHA384_FIXED_SIGNING,
        ED25519,
    },
};
use rsa::{
    pkcs1::{DecodeRsaPrivateKey, DecodeRsaPublicKey},
    pkcs8::{DecodePrivateKey, DecodePublicKey, EncodePrivateKey, EncodePublicKey, LineEnding},
    pss::{SigningKey as PssSigningKey, VerifyingKey as PssVerifyingKey},
    pkcs1v15::{SigningKey as Pkcs1v15SigningKey, VerifyingKey as Pkcs1v15VerifyingKey},
    signature::{RandomizedSigner, SignatureEncoding, Verifier},
    traits::PublicKeyParts,
    Oaep, Pkcs1v15Encrypt, RsaPrivateKey, RsaPublicKey,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use sha2::{Sha224, Sha256, Sha384, Sha512, Sha512_256};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tokio::{sync::Semaphore, task::JoinSet};
use zeroize::Zeroizing;

type HmacMd5 = Hmac<Md5>;
type HmacSha1 = Hmac<Sha1>;
type HmacSha256 = Hmac<Sha256>;
type HmacSha384 = Hmac<Sha384>;
type HmacSha512 = Hmac<Sha512>;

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
);
CREATE TABLE IF NOT EXISTS dev_toolbox_rsa_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    remark TEXT NOT NULL,
    key_algorithm TEXT NOT NULL DEFAULT 'rsa',
    key_bits INTEGER NOT NULL DEFAULT 2048,
    encryption_padding TEXT NOT NULL DEFAULT 'pkcs1v15',
    signature_scheme TEXT NOT NULL DEFAULT 'pkcs1v15-sha256',
    output_format TEXT NOT NULL DEFAULT 'base64',
    public_key_pem TEXT NOT NULL DEFAULT '',
    private_key_ciphertext TEXT NOT NULL DEFAULT '',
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
        .map_err(|_| "初始化编程工具箱数据表失败".to_string())?;
    if let Err(err) = conn.execute(
        "ALTER TABLE dev_toolbox_rsa_keys ADD COLUMN key_algorithm TEXT NOT NULL DEFAULT 'rsa'",
        [],
    ) {
        let msg = err.to_string();
        if !msg.contains("duplicate column name") {
            return Err("升级编程工具箱非对称密钥表失败".to_string());
        }
    }
    Ok(())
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
        "aes-128-gcm" => Ok("aes-128-gcm"),
        "aes-256-gcm" => Ok("aes-256-gcm"),
        "aes-128-cbc" => Ok("aes-128-cbc"),
        "aes-192-cbc" => Ok("aes-192-cbc"),
        "aes-256-cbc" => Ok("aes-256-cbc"),
        "aes-128-ctr" => Ok("aes-128-ctr"),
        "aes-256-ctr" => Ok("aes-256-ctr"),
        "aes-128-ecb" => Ok("aes-128-ecb"),
        "aes-192-ecb" => Ok("aes-192-ecb"),
        "aes-256-ecb" => Ok("aes-256-ecb"),
        _ => Err("不支持的 AES 算法，请选择 GCM / CBC / CTR / ECB 系列算法".into()),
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
        "aes-128-gcm" | "aes-128-cbc" | "aes-128-ctr" | "aes-128-ecb" => 16,
        "aes-192-cbc" | "aes-192-ecb" => 24,
        "aes-256-gcm" | "aes-256-cbc" | "aes-256-ctr" | "aes-256-ecb" => 32,
        _ => 16,
    }
}

fn expected_iv_len(algorithm: &str) -> usize {
    match algorithm {
        "aes-128-gcm" | "aes-256-gcm" => 12,
        "aes-128-ecb" | "aes-192-ecb" | "aes-256-ecb" => 0,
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

fn decode_iv_material(raw: &str, encoding: &str, expected_len: usize) -> Result<Zeroizing<Vec<u8>>, String> {
    if expected_len == 0 {
        return Ok(Zeroizing::new(Vec::new()));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Zeroizing::new(vec![0u8; expected_len]));
    }
    let label = if expected_len == 12 { "Nonce（12 字节）" } else { "IV 偏移量" };
    decode_key_material(trimmed, encoding, expected_len, label)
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

fn ecb_encrypt_blocks<C>(cipher: &C, plain: &[u8]) -> Vec<u8>
where
    C: BlockEncrypt + BlockSizeUser<BlockSize = U16>,
{
    let padded = pkcs7_pad(plain);
    let mut out = Vec::with_capacity(padded.len());
    for chunk in padded.chunks_exact(16) {
        let mut block = CipherBlock::<C>::clone_from_slice(chunk);
        cipher.encrypt_block(&mut block);
        let encrypted: [u8; 16] = block.into();
        out.extend_from_slice(&encrypted);
    }
    out
}

fn ecb_decrypt_blocks<C>(cipher: &C, cipher_bytes: &[u8]) -> Result<Vec<u8>, String>
where
    C: BlockDecrypt + BlockSizeUser<BlockSize = U16>,
{
    if cipher_bytes.is_empty() || cipher_bytes.len() % 16 != 0 {
        return Err("密文长度不是 16 字节的整数倍，无法执行 ECB 解密".into());
    }
    let mut out = Vec::with_capacity(cipher_bytes.len());
    for chunk in cipher_bytes.chunks_exact(16) {
        let mut block = CipherBlock::<C>::clone_from_slice(chunk);
        cipher.decrypt_block(&mut block);
        let decrypted: [u8; 16] = block.into();
        out.extend_from_slice(&decrypted);
    }
    pkcs7_unpad(&out)
}

fn ctr_xor_blocks<C>(cipher: &C, iv: &[u8; 16], data: &[u8]) -> Vec<u8>
where
    C: BlockEncrypt + BlockSizeUser<BlockSize = U16>,
{
    let mut out = Vec::with_capacity(data.len());
    let mut counter = u128::from_be_bytes(*iv);
    for chunk in data.chunks(16) {
        let counter_bytes = counter.to_be_bytes();
        let mut block = CipherBlock::<C>::clone_from_slice(&counter_bytes);
        cipher.encrypt_block(&mut block);
        let keystream: [u8; 16] = block.into();
        for (i, &b) in chunk.iter().enumerate() {
            out.push(b ^ keystream[i]);
        }
        counter = counter.wrapping_add(1);
    }
    out
}

fn iv_array_16(iv: &[u8]) -> Result<[u8; 16], String> {
    iv.try_into().map_err(|_| "IV 偏移量必须为 16 字节".to_string())
}

fn aes_encrypt(algorithm: &str, key: &[u8], iv: &[u8], plain: &[u8]) -> Result<Vec<u8>, String> {
    match algorithm {
        "aes-128-gcm" => {
            if iv.len() != 12 {
                return Err("GCM Nonce 必须为 12 字节".into());
            }
            let cipher = Aes128Gcm::new_from_slice(key).map_err(|_| "AES-128 密钥无效".to_string())?;
            cipher
                .encrypt(Nonce::from_slice(iv), plain)
                .map_err(|_| "AES-128-GCM 加密失败".to_string())
        }
        "aes-256-gcm" => {
            if iv.len() != 12 {
                return Err("GCM Nonce 必须为 12 字节".into());
            }
            let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "AES-256 密钥无效".to_string())?;
            cipher
                .encrypt(Nonce::from_slice(iv), plain)
                .map_err(|_| "AES-256-GCM 加密失败".to_string())
        }
        "aes-128-cbc" => {
            let iv16 = iv_array_16(iv)?;
            let cipher = Aes128::new_from_slice(key).map_err(|_| "AES-128 密钥无效".to_string())?;
            Ok(cbc_encrypt_blocks(&cipher, &iv16, plain))
        }
        "aes-192-cbc" => {
            let iv16 = iv_array_16(iv)?;
            let cipher = Aes192::new_from_slice(key).map_err(|_| "AES-192 密钥无效".to_string())?;
            Ok(cbc_encrypt_blocks(&cipher, &iv16, plain))
        }
        "aes-256-cbc" => {
            let iv16 = iv_array_16(iv)?;
            let cipher = Aes256::new_from_slice(key).map_err(|_| "AES-256 密钥无效".to_string())?;
            Ok(cbc_encrypt_blocks(&cipher, &iv16, plain))
        }
        "aes-128-ctr" => {
            let iv16 = iv_array_16(iv)?;
            let cipher = Aes128::new_from_slice(key).map_err(|_| "AES-128 密钥无效".to_string())?;
            Ok(ctr_xor_blocks(&cipher, &iv16, plain))
        }
        "aes-256-ctr" => {
            let iv16 = iv_array_16(iv)?;
            let cipher = Aes256::new_from_slice(key).map_err(|_| "AES-256 密钥无效".to_string())?;
            Ok(ctr_xor_blocks(&cipher, &iv16, plain))
        }
        "aes-128-ecb" => {
            let cipher = Aes128::new_from_slice(key).map_err(|_| "AES-128 密钥无效".to_string())?;
            Ok(ecb_encrypt_blocks(&cipher, plain))
        }
        "aes-192-ecb" => {
            let cipher = Aes192::new_from_slice(key).map_err(|_| "AES-192 密钥无效".to_string())?;
            Ok(ecb_encrypt_blocks(&cipher, plain))
        }
        "aes-256-ecb" => {
            let cipher = Aes256::new_from_slice(key).map_err(|_| "AES-256 密钥无效".to_string())?;
            Ok(ecb_encrypt_blocks(&cipher, plain))
        }
        _ => Err("不支持的 AES 算法".into()),
    }
}

fn aes_decrypt(algorithm: &str, key: &[u8], iv: &[u8], cipher_bytes: &[u8]) -> Result<Vec<u8>, String> {
    match algorithm {
        "aes-128-gcm" => {
            if iv.len() != 12 {
                return Err("GCM Nonce 必须为 12 字节".into());
            }
            let cipher = Aes128Gcm::new_from_slice(key).map_err(|_| "AES-128 密钥无效".to_string())?;
            cipher
                .decrypt(Nonce::from_slice(iv), cipher_bytes)
                .map_err(|_| "GCM 认证标签校验失败，请检查密钥、12 字节 Nonce 或密文是否完整".to_string())
        }
        "aes-256-gcm" => {
            if iv.len() != 12 {
                return Err("GCM Nonce 必须为 12 字节".into());
            }
            let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "AES-256 密钥无效".to_string())?;
            cipher
                .decrypt(Nonce::from_slice(iv), cipher_bytes)
                .map_err(|_| "GCM 认证标签校验失败，请检查密钥、12 字节 Nonce 或密文是否完整".to_string())
        }
        "aes-128-cbc" => {
            let iv16 = iv_array_16(iv)?;
            let cipher = Aes128::new_from_slice(key).map_err(|_| "AES-128 密钥无效".to_string())?;
            cbc_decrypt_blocks(&cipher, &iv16, cipher_bytes)
        }
        "aes-192-cbc" => {
            let iv16 = iv_array_16(iv)?;
            let cipher = Aes192::new_from_slice(key).map_err(|_| "AES-192 密钥无效".to_string())?;
            cbc_decrypt_blocks(&cipher, &iv16, cipher_bytes)
        }
        "aes-256-cbc" => {
            let iv16 = iv_array_16(iv)?;
            let cipher = Aes256::new_from_slice(key).map_err(|_| "AES-256 密钥无效".to_string())?;
            cbc_decrypt_blocks(&cipher, &iv16, cipher_bytes)
        }
        "aes-128-ctr" => {
            let iv16 = iv_array_16(iv)?;
            let cipher = Aes128::new_from_slice(key).map_err(|_| "AES-128 密钥无效".to_string())?;
            Ok(ctr_xor_blocks(&cipher, &iv16, cipher_bytes))
        }
        "aes-256-ctr" => {
            let iv16 = iv_array_16(iv)?;
            let cipher = Aes256::new_from_slice(key).map_err(|_| "AES-256 密钥无效".to_string())?;
            Ok(ctr_xor_blocks(&cipher, &iv16, cipher_bytes))
        }
        "aes-128-ecb" => {
            let cipher = Aes128::new_from_slice(key).map_err(|_| "AES-128 密钥无效".to_string())?;
            ecb_decrypt_blocks(&cipher, cipher_bytes)
        }
        "aes-192-ecb" => {
            let cipher = Aes192::new_from_slice(key).map_err(|_| "AES-192 密钥无效".to_string())?;
            ecb_decrypt_blocks(&cipher, cipher_bytes)
        }
        "aes-256-ecb" => {
            let cipher = Aes256::new_from_slice(key).map_err(|_| "AES-256 密钥无效".to_string())?;
            ecb_decrypt_blocks(&cipher, cipher_bytes)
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
        let iv_len = expected_iv_len(&algorithm);
        let iv_preview = if iv_len == 0 {
            "ECB 无需 IV".to_string()
        } else if iv_plain.trim().is_empty() {
            if iv_len == 12 {
                "全零 Nonce（12 字节 0x00）".to_string()
            } else {
                "全零 IV（16 字节 0x00）".to_string()
            }
        } else {
            mask_preview(&iv_plain)
        };
        items.push(DevToolboxAesKeySummary {
            id,
            remark,
            algorithm,
            key_encoding,
            key_preview: mask_preview(&key_plain),
            iv_encoding,
            iv_preview,
            has_iv: iv_len > 0 && !iv_plain.trim().is_empty(),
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

    let expected_iv = expected_iv_len(algorithm);
    let iv_ciphertext = if expected_iv == 0 || input.clear_iv.unwrap_or(false) {
        String::new()
    } else {
        match input.iv.as_deref().map(str::trim) {
            Some("") => String::new(),
            Some(raw_iv) => {
                let _ = decode_iv_material(raw_iv, iv_encoding, expected_iv)?;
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
                        let _ = decode_iv_material(&plain_iv, iv_encoding, expected_iv)?;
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
    iv: &[u8],
    format: &str,
    mode: &str,
    text: &str,
) -> Result<String, String> {
    match mode {
        "encrypt" => {
            let encrypted = aes_encrypt(algorithm, key, iv, text.as_bytes())?;
            Ok(encode_ciphertext(&encrypted, format))
        }
        "decrypt" => {
            let cipher_bytes = decode_ciphertext(text, format)?;
            let plain_bytes = aes_decrypt(algorithm, key, iv, &cipher_bytes)?;
            String::from_utf8(plain_bytes)
                .map_err(|_| "解密后的字节不是有效的 UTF-8 文本，请检查密钥、IV/Nonce 或密文格式".to_string())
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
    let iv_bytes = decode_iv_material(&iv_plain, &iv_encoding, expected_iv_len(&algorithm))?;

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
        "sha224" => {
            let mut hasher = Sha224::new();
            hasher.update(payload);
            Ok(hex::encode(hasher.finalize()))
        }
        "sha256" => {
            let mut hasher = Sha256::new();
            hasher.update(payload);
            Ok(hex::encode(hasher.finalize()))
        }
        "sha384" => {
            let mut hasher = Sha384::new();
            hasher.update(payload);
            Ok(hex::encode(hasher.finalize()))
        }
        "sha512" => {
            let mut hasher = Sha512::new();
            hasher.update(payload);
            Ok(hex::encode(hasher.finalize()))
        }
        "sha512-256" => {
            let mut hasher = Sha512_256::new();
            hasher.update(payload);
            Ok(hex::encode(hasher.finalize()))
        }
        "hmac-md5" => {
            let key = hmac_key.unwrap_or(&[]);
            let mut mac = <HmacMd5 as Mac>::new_from_slice(key)
                .map_err(|_| "HMAC-MD5 密钥初始化失败".to_string())?;
            mac.update(payload);
            Ok(hex::encode(mac.finalize().into_bytes()))
        }
        "hmac-sha1" => {
            let key = hmac_key.unwrap_or(&[]);
            let mut mac = <HmacSha1 as Mac>::new_from_slice(key)
                .map_err(|_| "HMAC-SHA1 密钥初始化失败".to_string())?;
            mac.update(payload);
            Ok(hex::encode(mac.finalize().into_bytes()))
        }
        "hmac-sha256" => {
            let key = hmac_key.unwrap_or(&[]);
            let mut mac = <HmacSha256 as Mac>::new_from_slice(key)
                .map_err(|_| "HMAC-SHA256 密钥初始化失败".to_string())?;
            mac.update(payload);
            Ok(hex::encode(mac.finalize().into_bytes()))
        }
        "hmac-sha384" => {
            let key = hmac_key.unwrap_or(&[]);
            let mut mac = <HmacSha384 as Mac>::new_from_slice(key)
                .map_err(|_| "HMAC-SHA384 密钥初始化失败".to_string())?;
            mac.update(payload);
            Ok(hex::encode(mac.finalize().into_bytes()))
        }
        "hmac-sha512" => {
            let key = hmac_key.unwrap_or(&[]);
            let mut mac = <HmacSha512 as Mac>::new_from_slice(key)
                .map_err(|_| "HMAC-SHA512 密钥初始化失败".to_string())?;
            mac.update(payload);
            Ok(hex::encode(mac.finalize().into_bytes()))
        }
        _ => Err("不支持的摘要算法".into()),
    }
}

fn compute_salted_digest(algorithm: &str, input: &str, salt: &str, salt_mode: &str) -> Result<String, String> {
    if algorithm.starts_with("hmac-") {
        return compute_hash_hex(algorithm, input.as_bytes(), Some(salt.as_bytes()));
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
        "sha224" => "sha224",
        "sha256" => "sha256",
        "sha384" => "sha384",
        "sha512" => "sha512",
        "sha512-256" => "sha512-256",
        "hmac-md5" => "hmac-md5",
        "hmac-sha1" => "hmac-sha1",
        "hmac-sha256" => "hmac-sha256",
        "hmac-sha384" => "hmac-sha384",
        "hmac-sha512" => "hmac-sha512",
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxRsaKeySummary {
    pub id: i64,
    pub remark: String,
    pub key_algorithm: String,
    pub key_bits: i64,
    pub encryption_padding: String,
    pub signature_scheme: String,
    pub output_format: String,
    pub public_key_pem: String,
    pub has_public_key: bool,
    pub has_private_key: bool,
    pub private_key_preview: String,
    pub is_default: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxRsaKeySecret {
    pub public_key_pem: String,
    pub private_key_pem: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxRsaKeyInput {
    pub id: Option<i64>,
    pub remark: String,
    pub key_algorithm: Option<String>,
    pub key_bits: i64,
    pub encryption_padding: String,
    pub signature_scheme: String,
    pub output_format: String,
    pub public_key_pem: Option<String>,
    pub private_key_pem: Option<String>,
    pub clear_private_key: Option<bool>,
    pub is_default: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxRsaKeypairResult {
    pub public_key_pem: String,
    pub private_key_pem: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxRsaVerifyResult {
    pub valid: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolboxRsaKeyFilesResult {
    pub public_key_pem: Option<String>,
    pub private_key_pem: Option<String>,
    pub key_algorithm: Option<String>,
    pub key_bits: Option<i64>,
    pub public_file: Option<String>,
    pub private_file: Option<String>,
    pub warnings: Vec<String>,
}

const P256_SPKI_PREFIX: &[u8] = &[
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08,
    0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];
const P384_SPKI_PREFIX: &[u8] = &[
    0x30, 0x76, 0x30, 0x10, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x05,
    0x2b, 0x81, 0x04, 0x00, 0x22, 0x03, 0x62, 0x00,
];
const ED25519_SPKI_PREFIX: &[u8] = &[
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

fn normalize_asymmetric_key_algorithm(value: Option<&str>) -> PlatformResult<&'static str> {
    match value.unwrap_or("rsa").trim().to_ascii_lowercase().as_str() {
        "" | "rsa" => Ok("rsa"),
        "ecdsa-p256" | "p256" | "secp256r1" => Ok("ecdsa-p256"),
        "ecdsa-p384" | "p384" | "secp384r1" => Ok("ecdsa-p384"),
        "ed25519" => Ok("ed25519"),
        _ => Err("不支持的非对称密钥算法，仅支持 RSA / ECDSA P-256 / ECDSA P-384 / Ed25519".into()),
    }
}

fn normalize_rsa_key_bits(bits: i64) -> PlatformResult<usize> {
    match bits {
        1024 | 2048 | 3072 | 4096 => Ok(bits as usize),
        _ => Err("RSA 密钥位数仅支持 1024 / 2048 / 3072 / 4096".into()),
    }
}

fn normalize_asymmetric_key_bits(algorithm: &str, bits: i64) -> PlatformResult<i64> {
    match algorithm {
        "rsa" => Ok(normalize_rsa_key_bits(bits)? as i64),
        "ecdsa-p256" => Ok(256),
        "ecdsa-p384" => Ok(384),
        "ed25519" => Ok(255),
        _ => Err("不支持的非对称密钥算法".into()),
    }
}

fn normalize_asymmetric_encryption_padding(algorithm: &str, padding: &str) -> PlatformResult<&'static str> {
    if algorithm != "rsa" {
        return Ok("none");
    }
    match padding.trim() {
        "pkcs1v15" => Ok("pkcs1v15"),
        "oaep-sha1" => Ok("oaep-sha1"),
        "oaep-sha256" => Ok("oaep-sha256"),
        _ => Err("不支持的 RSA 加密填充模式".into()),
    }
}

fn normalize_asymmetric_signature_scheme(algorithm: &str, scheme: &str) -> PlatformResult<&'static str> {
    match algorithm {
        "rsa" => match scheme.trim() {
            "pkcs1v15-sha256" => Ok("pkcs1v15-sha256"),
            "pkcs1v15-sha1" => Ok("pkcs1v15-sha1"),
            "pkcs1v15-sha512" => Ok("pkcs1v15-sha512"),
            "pss-sha256" => Ok("pss-sha256"),
            _ => Err("不支持的 RSA 签名算法".into()),
        },
        "ecdsa-p256" => match scheme.trim() {
            "ecdsa-sha256-asn1" => Ok("ecdsa-sha256-asn1"),
            "ecdsa-sha256-p1363" => Ok("ecdsa-sha256-p1363"),
            _ => Err("ECDSA P-256 仅支持 SHA-256 (ASN.1 DER) 或 SHA-256 (IEEE P1363 / ES256)".into()),
        },
        "ecdsa-p384" => match scheme.trim() {
            "ecdsa-sha384-asn1" => Ok("ecdsa-sha384-asn1"),
            "ecdsa-sha384-p1363" => Ok("ecdsa-sha384-p1363"),
            _ => Err("ECDSA P-384 仅支持 SHA-384 (ASN.1 DER) 或 SHA-384 (IEEE P1363 / ES384)".into()),
        },
        "ed25519" => match scheme.trim() {
            "ed25519" | "" => Ok("ed25519"),
            _ => Err("Ed25519 仅支持 Ed25519 (EdDSA) 签名算法".into()),
        },
        _ => Err("不支持的签名算法".into()),
    }
}

fn normalize_rsa_output_format(format: &str) -> PlatformResult<&'static str> {
    match format.trim() {
        "base64" => Ok("base64"),
        "hex_upper" => Ok("hex_upper"),
        "hex_lower" => Ok("hex_lower"),
        _ => Err("不支持的输出格式".into()),
    }
}

fn decode_pem_der(pem: &str, allowed_labels: &[&str]) -> Result<Vec<u8>, String> {
    let blocks = extract_pem_blocks(pem);
    let (_, block) = blocks
        .into_iter()
        .find(|(label, _)| allowed_labels.iter().any(|allowed| label.eq_ignore_ascii_case(allowed)))
        .ok_or_else(|| "PEM 格式缺少有效的 BEGIN/END 区块".to_string())?;
    let compact: String = block
        .lines()
        .filter(|line| !line.starts_with("-----"))
        .map(str::trim)
        .collect();
    BASE64_STANDARD
        .decode(compact.as_bytes())
        .map_err(|_| "PEM 内容不是有效的 Base64 编码".to_string())
}

fn encode_spki_pem(prefix: &[u8], raw_public_key: &[u8]) -> String {
    let mut der = Vec::with_capacity(prefix.len() + raw_public_key.len());
    der.extend_from_slice(prefix);
    der.extend_from_slice(raw_public_key);
    wrap_pem_block("PUBLIC KEY", &BASE64_STANDARD.encode(&der))
}

fn parse_ecc_public_key_raw(algorithm: &str, pem: &str) -> Result<Vec<u8>, String> {
    let trimmed = pem.trim();
    if trimmed.is_empty() {
        return Err("请先在当前规则中配置公钥 PEM".to_string());
    }
    let der = decode_pem_der(trimmed, &["PUBLIC KEY"])?;
    let (prefix, expected_len, label) = match algorithm {
        "ecdsa-p256" => (P256_SPKI_PREFIX, 65usize, "ECDSA P-256"),
        "ecdsa-p384" => (P384_SPKI_PREFIX, 97usize, "ECDSA P-384"),
        "ed25519" => (ED25519_SPKI_PREFIX, 32usize, "Ed25519"),
        _ => return Err("不支持的椭圆曲线算法".to_string()),
    };
    let raw = der
        .strip_prefix(prefix)
        .ok_or_else(|| format!("公钥 PEM 与所选 {label} 曲线不匹配，请确认是标准 SPKI PUBLIC KEY"))?;
    if raw.len() != expected_len {
        return Err(format!("{label} 公钥长度无效"));
    }
    Ok(raw.to_vec())
}

fn validate_ecc_private_key_pem(algorithm: &str, pem: &str) -> Result<Vec<u8>, String> {
    let trimmed = pem.trim();
    if trimmed.is_empty() {
        return Err("请先在当前规则中配置私钥 PEM".to_string());
    }
    let der = decode_pem_der(trimmed, &["PRIVATE KEY"])?;
    let rng = SystemRandom::new();
    match algorithm {
        "ecdsa-p256" => {
            EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &der, &rng)
                .map_err(|_| "私钥 PEM 解析失败：请确认是未加密的 PKCS#8 P-256 私钥".to_string())?;
        }
        "ecdsa-p384" => {
            EcdsaKeyPair::from_pkcs8(&ECDSA_P384_SHA384_ASN1_SIGNING, &der, &rng)
                .map_err(|_| "私钥 PEM 解析失败：请确认是未加密的 PKCS#8 P-384 私钥".to_string())?;
        }
        "ed25519" => {
            Ed25519KeyPair::from_pkcs8_maybe_unchecked(&der)
                .map_err(|_| "私钥 PEM 解析失败：请确认是未加密的 PKCS#8 Ed25519 私钥".to_string())?;
        }
        _ => return Err("不支持的椭圆曲线算法".to_string()),
    }
    Ok(der)
}

fn detect_ecc_public_key_algorithm(pem: &str) -> Option<&'static str> {
    for alg in ["ecdsa-p256", "ecdsa-p384", "ed25519"] {
        if parse_ecc_public_key_raw(alg, pem).is_ok() {
            return Some(alg);
        }
    }
    None
}

fn detect_ecc_private_key_algorithm(pem: &str) -> Option<&'static str> {
    for alg in ["ecdsa-p256", "ecdsa-p384", "ed25519"] {
        if validate_ecc_private_key_pem(alg, pem).is_ok() {
            return Some(alg);
        }
    }
    None
}

fn ecc_sign_bytes(algorithm: &str, scheme: &str, priv_pem: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    let der = validate_ecc_private_key_pem(algorithm, priv_pem)?;
    let rng = SystemRandom::new();
    match (algorithm, scheme) {
        ("ecdsa-p256", "ecdsa-sha256-asn1") => {
            let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &der, &rng)
                .map_err(|_| "加载 ECDSA P-256 私钥失败".to_string())?;
            let sig = pair.sign(&rng, data).map_err(|_| "ECDSA P-256 签名失败".to_string())?;
            Ok(sig.as_ref().to_vec())
        }
        ("ecdsa-p256", "ecdsa-sha256-p1363") => {
            let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &der, &rng)
                .map_err(|_| "加载 ECDSA P-256 私钥失败".to_string())?;
            let sig = pair.sign(&rng, data).map_err(|_| "ECDSA P-256 签名失败".to_string())?;
            Ok(sig.as_ref().to_vec())
        }
        ("ecdsa-p384", "ecdsa-sha384-asn1") => {
            let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P384_SHA384_ASN1_SIGNING, &der, &rng)
                .map_err(|_| "加载 ECDSA P-384 私钥失败".to_string())?;
            let sig = pair.sign(&rng, data).map_err(|_| "ECDSA P-384 签名失败".to_string())?;
            Ok(sig.as_ref().to_vec())
        }
        ("ecdsa-p384", "ecdsa-sha384-p1363") => {
            let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P384_SHA384_FIXED_SIGNING, &der, &rng)
                .map_err(|_| "加载 ECDSA P-384 私钥失败".to_string())?;
            let sig = pair.sign(&rng, data).map_err(|_| "ECDSA P-384 签名失败".to_string())?;
            Ok(sig.as_ref().to_vec())
        }
        ("ed25519", _) => {
            let pair = Ed25519KeyPair::from_pkcs8_maybe_unchecked(&der)
                .map_err(|_| "加载 Ed25519 私钥失败".to_string())?;
            Ok(pair.sign(data).as_ref().to_vec())
        }
        _ => Err("不支持的椭圆曲线签名算法".to_string()),
    }
}

fn ecc_verify_bytes(algorithm: &str, scheme: &str, pub_pem: &str, data: &[u8], sig_bytes: &[u8]) -> Result<bool, String> {
    let raw_pub = parse_ecc_public_key_raw(algorithm, pub_pem)?;
    let verifier = match (algorithm, scheme) {
        ("ecdsa-p256", "ecdsa-sha256-asn1") => UnparsedPublicKey::new(&ECDSA_P256_SHA256_ASN1, raw_pub),
        ("ecdsa-p256", "ecdsa-sha256-p1363") => UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, raw_pub),
        ("ecdsa-p384", "ecdsa-sha384-asn1") => UnparsedPublicKey::new(&ECDSA_P384_SHA384_ASN1, raw_pub),
        ("ecdsa-p384", "ecdsa-sha384-p1363") => UnparsedPublicKey::new(&ECDSA_P384_SHA384_FIXED, raw_pub),
        ("ed25519", _) => UnparsedPublicKey::new(&ED25519, raw_pub),
        _ => return Err("不支持的椭圆曲线验签算法".to_string()),
    };
    Ok(verifier.verify(data, sig_bytes).is_ok())
}

fn parse_rsa_public_key_pem(pem: &str) -> PlatformResult<RsaPublicKey> {
    let trimmed = pem.trim();
    if trimmed.is_empty() {
        return Err("请先在当前规则中配置公钥 PEM".into());
    }
    Ok(RsaPublicKey::from_public_key_pem(trimmed)
        .or_else(|_| RsaPublicKey::from_pkcs1_pem(trimmed))
        .map_err(|e| format!("公钥 PEM 解析失败: {e}"))?)
}

fn parse_rsa_private_key_pem(pem: &str) -> PlatformResult<RsaPrivateKey> {
    let trimmed = pem.trim();
    if trimmed.is_empty() {
        return Err("请先在当前规则中配置私钥 PEM".into());
    }
    Ok(RsaPrivateKey::from_pkcs8_pem(trimmed)
        .or_else(|_| RsaPrivateKey::from_pkcs1_pem(trimmed))
        .map_err(|e| format!("私钥 PEM 解析失败: {e}"))?)
}

fn mask_pem_preview(pem: &str) -> String {
    let trimmed = pem.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let single_line: String = trimmed
        .lines()
        .filter(|l| !l.starts_with("-----"))
        .collect::<Vec<_>>()
        .join("");
    let chars: Vec<char> = single_line.chars().collect();
    if chars.len() <= 12 {
        return "***已配置***".to_string();
    }
    let head: String = chars.iter().take(6).collect();
    let tail: String = chars.iter().skip(chars.len() - 6).collect();
    format!("{head}…{tail}")
}

fn query_rsa_key_summary(conn: &Connection, id: i64) -> PlatformResult<DevToolboxRsaKeySummary> {
    let mut stmt = conn
        .prepare(
            "SELECT id, remark, key_algorithm, key_bits, encryption_padding, signature_scheme, output_format, public_key_pem, private_key_ciphertext, is_default, updated_at
             FROM dev_toolbox_rsa_keys WHERE id = ?1",
        )
        .map_err(|e| e.to_string())?;
    let item = stmt
        .query_row(params![id], |row| {
            let public_key_pem: String = row.get(7)?;
            let priv_cipher: String = row.get(8)?;
            let priv_plain = if priv_cipher.is_empty() {
                String::new()
            } else {
                decrypt_secret(&priv_cipher).unwrap_or_default()
            };
            Ok(DevToolboxRsaKeySummary {
                id: row.get(0)?,
                remark: row.get(1)?,
                key_algorithm: row.get(2)?,
                key_bits: row.get(3)?,
                encryption_padding: row.get(4)?,
                signature_scheme: row.get(5)?,
                output_format: row.get(6)?,
                has_public_key: !public_key_pem.trim().is_empty(),
                public_key_pem,
                has_private_key: !priv_cipher.is_empty(),
                private_key_preview: mask_pem_preview(&priv_plain),
                is_default: row.get::<_, i64>(9)? != 0,
                updated_at: row.get(10)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(item)
}

#[tauri::command]
pub(crate) fn dev_toolbox_rsa_keys_list() -> PlatformResult<Vec<DevToolboxRsaKeySummary>> {
    let conn = open_db()?;
    ensure_schema(&conn)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, remark, key_algorithm, key_bits, encryption_padding, signature_scheme, output_format, public_key_pem, private_key_ciphertext, is_default, updated_at
             FROM dev_toolbox_rsa_keys
             ORDER BY is_default DESC, updated_at DESC, id DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let public_key_pem: String = row.get(7)?;
            let priv_cipher: String = row.get(8)?;
            let priv_plain = if priv_cipher.is_empty() {
                String::new()
            } else {
                decrypt_secret(&priv_cipher).unwrap_or_default()
            };
            Ok(DevToolboxRsaKeySummary {
                id: row.get(0)?,
                remark: row.get(1)?,
                key_algorithm: row.get(2)?,
                key_bits: row.get(3)?,
                encryption_padding: row.get(4)?,
                signature_scheme: row.get(5)?,
                output_format: row.get(6)?,
                has_public_key: !public_key_pem.trim().is_empty(),
                public_key_pem,
                has_private_key: !priv_cipher.is_empty(),
                private_key_preview: mask_pem_preview(&priv_plain),
                is_default: row.get::<_, i64>(9)? != 0,
                updated_at: row.get(10)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut list = Vec::new();
    for item in rows {
        list.push(item.map_err(|e| e.to_string())?);
    }
    Ok(list)
}

#[tauri::command]
pub(crate) fn dev_toolbox_rsa_key_reveal(id: i64) -> PlatformResult<DevToolboxRsaKeySecret> {
    let conn = open_db()?;
    ensure_schema(&conn)?;
    let (public_key_pem, priv_cipher): (String, String) = conn
        .query_row(
            "SELECT public_key_pem, private_key_ciphertext FROM dev_toolbox_rsa_keys WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "未找到指定的 RSA 规则".to_string())?;
    let private_key_pem = if priv_cipher.is_empty() {
        String::new()
    } else {
        decrypt_secret(&priv_cipher)?
    };
    Ok(DevToolboxRsaKeySecret {
        public_key_pem,
        private_key_pem,
    })
}

#[tauri::command]
pub(crate) fn dev_toolbox_rsa_generate_keypair(
    key_bits: i64,
    key_algorithm: Option<String>,
) -> PlatformResult<DevToolboxRsaKeypairResult> {
    let algorithm = normalize_asymmetric_key_algorithm(key_algorithm.as_deref())?;
    match algorithm {
        "rsa" => {
            let bits = normalize_rsa_key_bits(key_bits)?;
            let mut rng = rand::thread_rng();
            let private_key =
                RsaPrivateKey::new(&mut rng, bits).map_err(|e| format!("生成 RSA 密钥对失败: {e}"))?;
            let public_key = RsaPublicKey::from(&private_key);
            let private_key_pem = private_key
                .to_pkcs8_pem(LineEnding::LF)
                .map_err(|e| format!("导出私钥 PEM 失败: {e}"))?
                .to_string();
            let public_key_pem = public_key
                .to_public_key_pem(LineEnding::LF)
                .map_err(|e| format!("导出公钥 PEM 失败: {e}"))?;
            Ok(DevToolboxRsaKeypairResult {
                public_key_pem,
                private_key_pem,
            })
        }
        "ecdsa-p256" => {
            let rng = SystemRandom::new();
            let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &rng)
                .map_err(|_| "生成 ECDSA P-256 密钥对失败".to_string())?;
            let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, pkcs8.as_ref(), &rng)
                .map_err(|_| "解析生成的 ECDSA P-256 密钥对失败".to_string())?;
            let private_key_pem = wrap_pem_block("PRIVATE KEY", &BASE64_STANDARD.encode(pkcs8.as_ref()));
            let public_key_pem = encode_spki_pem(P256_SPKI_PREFIX, pair.public_key().as_ref());
            Ok(DevToolboxRsaKeypairResult {
                public_key_pem,
                private_key_pem,
            })
        }
        "ecdsa-p384" => {
            let rng = SystemRandom::new();
            let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P384_SHA384_ASN1_SIGNING, &rng)
                .map_err(|_| "生成 ECDSA P-384 密钥对失败".to_string())?;
            let pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P384_SHA384_ASN1_SIGNING, pkcs8.as_ref(), &rng)
                .map_err(|_| "解析生成的 ECDSA P-384 密钥对失败".to_string())?;
            let private_key_pem = wrap_pem_block("PRIVATE KEY", &BASE64_STANDARD.encode(pkcs8.as_ref()));
            let public_key_pem = encode_spki_pem(P384_SPKI_PREFIX, pair.public_key().as_ref());
            Ok(DevToolboxRsaKeypairResult {
                public_key_pem,
                private_key_pem,
            })
        }
        "ed25519" => {
            let rng = SystemRandom::new();
            let pkcs8 = Ed25519KeyPair::generate_pkcs8(&rng)
                .map_err(|_| "生成 Ed25519 密钥对失败".to_string())?;
            let pair = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref())
                .map_err(|_| "解析生成的 Ed25519 密钥对失败".to_string())?;
            let private_key_pem = wrap_pem_block("PRIVATE KEY", &BASE64_STANDARD.encode(pkcs8.as_ref()));
            let public_key_pem = encode_spki_pem(ED25519_SPKI_PREFIX, pair.public_key().as_ref());
            Ok(DevToolboxRsaKeypairResult {
                public_key_pem,
                private_key_pem,
            })
        }
        _ => Err("不支持的非对称密钥算法".into()),
    }
}

#[tauri::command]
pub(crate) fn dev_toolbox_rsa_key_save(
    input: DevToolboxRsaKeyInput,
) -> PlatformResult<DevToolboxRsaKeySummary> {
    let remark = input.remark.trim();
    if remark.is_empty() {
        return Err("请填写规则备注".into());
    }
    let key_algorithm = normalize_asymmetric_key_algorithm(input.key_algorithm.as_deref())?;
    let key_bits = normalize_asymmetric_key_bits(key_algorithm, input.key_bits)?;
    let encryption_padding = normalize_asymmetric_encryption_padding(key_algorithm, &input.encryption_padding)?;
    let signature_scheme = normalize_asymmetric_signature_scheme(key_algorithm, &input.signature_scheme)?;
    let output_format = normalize_rsa_output_format(&input.output_format)?;

    let public_key_pem = input.public_key_pem.unwrap_or_default().trim().to_string();
    if !public_key_pem.is_empty() {
        if key_algorithm == "rsa" {
            parse_rsa_public_key_pem(&public_key_pem)?;
        } else {
            parse_ecc_public_key_raw(key_algorithm, &public_key_pem)?;
        }
    }

    let mut conn = open_db()?;
    ensure_schema(&conn)?;

    let existing_priv_cipher: Option<String> = if let Some(id) = input.id {
        Some(
            conn.query_row(
                "SELECT private_key_ciphertext FROM dev_toolbox_rsa_keys WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "未找到指定的密钥规则".to_string())?,
        )
    } else {
        None
    };

    let priv_cipher = if input.clear_private_key.unwrap_or(false) {
        String::new()
    } else if let Some(priv_pem) = input.private_key_pem {
        let trimmed = priv_pem.trim();
        if trimmed.is_empty() {
            existing_priv_cipher.unwrap_or_default()
        } else {
            if key_algorithm == "rsa" {
                parse_rsa_private_key_pem(trimmed)?;
            } else {
                validate_ecc_private_key_pem(key_algorithm, trimmed)?;
            }
            encrypt_secret(trimmed)?
        }
    } else {
        existing_priv_cipher.unwrap_or_default()
    };

    if public_key_pem.is_empty() && priv_cipher.is_empty() {
        return Err("公钥和私钥不能同时为空，请至少配置一项或生成新密钥对".into());
    }

    let now = chrono::Utc::now().timestamp();
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM dev_toolbox_rsa_keys", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let set_default = input.is_default.unwrap_or(false) || (input.id.is_none() && count == 0);

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    if set_default {
        tx.execute("UPDATE dev_toolbox_rsa_keys SET is_default = 0", [])
            .map_err(|e| e.to_string())?;
    }

    let saved_id = if let Some(id) = input.id {
        tx.execute(
            "UPDATE dev_toolbox_rsa_keys
             SET remark = ?1, key_algorithm = ?2, key_bits = ?3, encryption_padding = ?4, signature_scheme = ?5, output_format = ?6,
                 public_key_pem = ?7, private_key_ciphertext = ?8, is_default = CASE WHEN ?9 = 1 THEN 1 ELSE is_default END, updated_at = ?10
             WHERE id = ?11",
            params![
                remark,
                key_algorithm,
                key_bits,
                encryption_padding,
                signature_scheme,
                output_format,
                public_key_pem,
                priv_cipher,
                if set_default { 1 } else { 0 },
                now,
                id
            ],
        )
        .map_err(|e| e.to_string())?;
        id
    } else {
        tx.execute(
            "INSERT INTO dev_toolbox_rsa_keys (remark, key_algorithm, key_bits, encryption_padding, signature_scheme, output_format, public_key_pem, private_key_ciphertext, is_default, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                remark,
                key_algorithm,
                key_bits,
                encryption_padding,
                signature_scheme,
                output_format,
                public_key_pem,
                priv_cipher,
                if set_default { 1 } else { 0 },
                now,
                now
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.last_insert_rowid()
    };

    tx.commit().map_err(|e| e.to_string())?;
    query_rsa_key_summary(&conn, saved_id)
}

#[tauri::command]
pub(crate) fn dev_toolbox_rsa_key_delete(id: i64) -> PlatformResult<()> {
    let conn = open_db()?;
    ensure_schema(&conn)?;
    let was_default: i64 = conn
        .query_row(
            "SELECT is_default FROM dev_toolbox_rsa_keys WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "未找到指定的 RSA 规则".to_string())?;
    conn.execute("DELETE FROM dev_toolbox_rsa_keys WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    if was_default != 0 {
        let _ = conn.execute(
            "UPDATE dev_toolbox_rsa_keys SET is_default = 1 WHERE id = (SELECT id FROM dev_toolbox_rsa_keys ORDER BY updated_at DESC, id DESC LIMIT 1)",
            [],
        );
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn dev_toolbox_rsa_key_set_default(id: i64) -> PlatformResult<()> {
    let mut conn = open_db()?;
    ensure_schema(&conn)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    tx.execute("UPDATE dev_toolbox_rsa_keys SET is_default = 0", [])
        .map_err(|e| e.to_string())?;
    let changed = tx
        .execute("UPDATE dev_toolbox_rsa_keys SET is_default = 1 WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    if changed == 0 {
        return Err("未找到指定的 RSA 规则".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

fn rsa_encrypt_bytes(pub_key: &RsaPublicKey, padding: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    let mut rng = rand::thread_rng();
    match padding {
        "pkcs1v15" => pub_key
            .encrypt(&mut rng, Pkcs1v15Encrypt, data)
            .map_err(|e| format!("RSA 公钥加密失败: {e}")),
        "oaep-sha1" => pub_key
            .encrypt(&mut rng, Oaep::new::<Sha1>(), data)
            .map_err(|e| format!("RSA OAEP-SHA1 加密失败: {e}")),
        "oaep-sha256" => pub_key
            .encrypt(&mut rng, Oaep::new::<Sha256>(), data)
            .map_err(|e| format!("RSA OAEP-SHA256 加密失败: {e}")),
        _ => Err("不支持的 RSA 加密填充模式".into()),
    }
}

fn rsa_decrypt_bytes(priv_key: &RsaPrivateKey, padding: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    match padding {
        "pkcs1v15" => priv_key
            .decrypt(Pkcs1v15Encrypt, data)
            .map_err(|e| format!("RSA 私钥解密失败: {e}")),
        "oaep-sha1" => priv_key
            .decrypt(Oaep::new::<Sha1>(), data)
            .map_err(|e| format!("RSA OAEP-SHA1 解密失败: {e}")),
        "oaep-sha256" => priv_key
            .decrypt(Oaep::new::<Sha256>(), data)
            .map_err(|e| format!("RSA OAEP-SHA256 解密失败: {e}")),
        _ => Err("不支持的 RSA 加密填充模式".into()),
    }
}

fn rsa_sign_bytes(priv_key: &RsaPrivateKey, scheme: &str, data: &[u8]) -> Result<Vec<u8>, String> {
    let mut rng = rand::thread_rng();
    match scheme {
        "pkcs1v15-sha256" => {
            let signing_key = Pkcs1v15SigningKey::<Sha256>::new(priv_key.clone());
            Ok(signing_key.sign_with_rng(&mut rng, data).to_vec())
        }
        "pkcs1v15-sha1" => {
            let signing_key = Pkcs1v15SigningKey::<Sha1>::new_unprefixed(priv_key.clone());
            Ok(signing_key.sign_with_rng(&mut rng, data).to_vec())
        }
        "pkcs1v15-sha512" => {
            let signing_key = Pkcs1v15SigningKey::<Sha512>::new(priv_key.clone());
            Ok(signing_key.sign_with_rng(&mut rng, data).to_vec())
        }
        "pss-sha256" => {
            let signing_key = PssSigningKey::<Sha256>::new(priv_key.clone());
            Ok(signing_key.sign_with_rng(&mut rng, data).to_vec())
        }
        _ => Err("不支持的 RSA 签名算法".into()),
    }
}

fn rsa_verify_bytes(
    pub_key: &RsaPublicKey,
    scheme: &str,
    data: &[u8],
    sig_bytes: &[u8],
) -> Result<bool, String> {
    match scheme {
        "pkcs1v15-sha256" => {
            let verifying_key = Pkcs1v15VerifyingKey::<Sha256>::new(pub_key.clone());
            let Ok(sig) = rsa::pkcs1v15::Signature::try_from(sig_bytes) else {
                return Ok(false);
            };
            Ok(verifying_key.verify(data, &sig).is_ok())
        }
        "pkcs1v15-sha1" => {
            let verifying_key = Pkcs1v15VerifyingKey::<Sha1>::new_unprefixed(pub_key.clone());
            let Ok(sig) = rsa::pkcs1v15::Signature::try_from(sig_bytes) else {
                return Ok(false);
            };
            Ok(verifying_key.verify(data, &sig).is_ok())
        }
        "pkcs1v15-sha512" => {
            let verifying_key = Pkcs1v15VerifyingKey::<Sha512>::new(pub_key.clone());
            let Ok(sig) = rsa::pkcs1v15::Signature::try_from(sig_bytes) else {
                return Ok(false);
            };
            Ok(verifying_key.verify(data, &sig).is_ok())
        }
        "pss-sha256" => {
            let verifying_key = PssVerifyingKey::<Sha256>::new(pub_key.clone());
            let Ok(sig) = rsa::pss::Signature::try_from(sig_bytes) else {
                return Ok(false);
            };
            Ok(verifying_key.verify(data, &sig).is_ok())
        }
        _ => Err("不支持的 RSA 签名算法".into()),
    }
}

fn load_rsa_rule_row(
    conn: &Connection,
    key_id: i64,
) -> PlatformResult<(String, String, String, String, String, String)> {
    Ok(conn.query_row(
        "SELECT key_algorithm, encryption_padding, signature_scheme, output_format, public_key_pem, private_key_ciphertext
         FROM dev_toolbox_rsa_keys WHERE id = ?1",
        params![key_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "未找到指定的密钥规则".to_string())?)
}

#[tauri::command]
pub(crate) fn dev_toolbox_rsa_transform(
    key_id: i64,
    mode: String,
    input: String,
    batch_lines: Option<bool>,
) -> PlatformResult<DevToolboxAesTransformResult> {
    let conn = open_db()?;
    ensure_schema(&conn)?;
    let (key_algorithm, padding, scheme, output_format, pub_pem, priv_cipher) = load_rsa_rule_row(&conn, key_id)?;
    let is_rsa = key_algorithm == "rsa";

    let batch = batch_lines.unwrap_or(false);
    let mode = mode.trim();
    if !matches!(mode, "encrypt" | "decrypt" | "sign") {
        return Err("不支持的操作模式".into());
    }
    if !is_rsa && matches!(mode, "encrypt" | "decrypt") {
        return Err("椭圆曲线规则仅支持签名与验签，不支持直接加解密".into());
    }

    let pub_key = if is_rsa && mode == "encrypt" {
        Some(parse_rsa_public_key_pem(&pub_pem)?)
    } else {
        None
    };
    let rsa_priv_key = if is_rsa && (mode == "decrypt" || mode == "sign") {
        if priv_cipher.is_empty() {
            return Err("当前规则未配置私钥 PEM".into());
        }
        let priv_pem = decrypt_secret(&priv_cipher)?;
        Some(parse_rsa_private_key_pem(&priv_pem)?)
    } else {
        None
    };
    let ecc_priv_pem = if !is_rsa && mode == "sign" {
        if priv_cipher.is_empty() {
            return Err("当前规则未配置私钥 PEM".into());
        }
        let priv_pem = decrypt_secret(&priv_cipher)?;
        validate_ecc_private_key_pem(&key_algorithm, &priv_pem)?;
        Some(priv_pem)
    } else {
        None
    };

    let process_one = |item: &str| -> Result<String, String> {
        match mode {
            "encrypt" => {
                let bytes = rsa_encrypt_bytes(pub_key.as_ref().unwrap(), &padding, item.as_bytes())?;
                Ok(encode_ciphertext(&bytes, &output_format))
            }
            "decrypt" => {
                let cipher_bytes = decode_ciphertext(item, &output_format)?;
                let plain = rsa_decrypt_bytes(rsa_priv_key.as_ref().unwrap(), &padding, &cipher_bytes)?;
                String::from_utf8(plain).map_err(|_| "解密结果不是有效的 UTF-8 文本".to_string())
            }
            "sign" => {
                let sig = if is_rsa {
                    rsa_sign_bytes(rsa_priv_key.as_ref().unwrap(), &scheme, item.as_bytes())?
                } else {
                    ecc_sign_bytes(&key_algorithm, &scheme, ecc_priv_pem.as_deref().unwrap(), item.as_bytes())?
                };
                Ok(encode_ciphertext(&sig, &output_format))
            }
            _ => unreachable!(),
        }
    };

    if !batch {
        let output = process_one(&input)?;
        return Ok(DevToolboxAesTransformResult {
            output: output.clone(),
            format: output_format,
            lines: vec![DevToolboxTransformLine {
                line: 1,
                input,
                output,
                error: None,
            }],
        });
    }

    let mut lines = Vec::new();
    let mut joined = Vec::new();
    for (idx, raw_line) in input.lines().enumerate() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            lines.push(DevToolboxTransformLine {
                line: idx + 1,
                input: raw_line.to_string(),
                output: String::new(),
                error: None,
            });
            joined.push(String::new());
            continue;
        }
        match process_one(trimmed) {
            Ok(out) => {
                joined.push(out.clone());
                lines.push(DevToolboxTransformLine {
                    line: idx + 1,
                    input: raw_line.to_string(),
                    output: out,
                    error: None,
                });
            }
            Err(err) => {
                joined.push(format!("[错误] {err}"));
                lines.push(DevToolboxTransformLine {
                    line: idx + 1,
                    input: raw_line.to_string(),
                    output: String::new(),
                    error: Some(err),
                });
            }
        }
    }

    Ok(DevToolboxAesTransformResult {
        output: joined.join("\n"),
        format: output_format,
        lines,
    })
}

#[tauri::command]
pub(crate) fn dev_toolbox_rsa_verify(
    key_id: i64,
    input: String,
    signature: String,
) -> PlatformResult<DevToolboxRsaVerifyResult> {
    let conn = open_db()?;
    ensure_schema(&conn)?;
    let (key_algorithm, _padding, scheme, output_format, pub_pem, _priv_cipher) = load_rsa_rule_row(&conn, key_id)?;
    let sig_bytes = decode_ciphertext(signature.trim(), &output_format)?;
    let valid = if key_algorithm == "rsa" {
        let pub_key = parse_rsa_public_key_pem(&pub_pem)?;
        rsa_verify_bytes(&pub_key, &scheme, input.as_bytes(), &sig_bytes)?
    } else {
        ecc_verify_bytes(&key_algorithm, &scheme, &pub_pem, input.as_bytes(), &sig_bytes)?
    };
    Ok(DevToolboxRsaVerifyResult {
        valid,
        message: if valid {
            "验签通过：签名与原文匹配".to_string()
        } else {
            "验签失败：签名与原文不匹配或公钥/算法不一致".to_string()
        },
    })
}

const RSA_KEY_FILE_MAX_COUNT: usize = 6;
const RSA_KEY_FILE_MAX_BYTES: u64 = 256 * 1024;

fn supported_rsa_bits(bits: usize) -> Option<i64> {
    match bits {
        1024 | 2048 | 3072 | 4096 => Some(bits as i64),
        _ => None,
    }
}

fn wrap_pem_block(label: &str, base64_body: &str) -> String {
    let mut out = String::new();
    out.push_str(&format!("-----BEGIN {label}-----\n"));
    let bytes = base64_body.as_bytes();
    for chunk in bytes.chunks(64) {
        if let Ok(line) = std::str::from_utf8(chunk) {
            out.push_str(line);
            out.push('\n');
        }
    }
    out.push_str(&format!("-----END {label}-----"));
    out
}

fn extract_pem_blocks(content: &str) -> Vec<(String, String)> {
    let mut blocks = Vec::new();
    let normalized = content.replace("\r\n", "\n");
    let mut current_label: Option<String> = None;
    let mut current_lines: Vec<&str> = Vec::new();
    for line in normalized.lines() {
        let trimmed = line.trim();
        if current_label.is_none() {
            if let Some(rest) = trimmed.strip_prefix("-----BEGIN ") {
                if let Some(label) = rest.strip_suffix("-----") {
                    let label = label.trim();
                    if !label.is_empty() {
                        current_label = Some(label.to_string());
                        current_lines.clear();
                        current_lines.push(trimmed);
                    }
                }
            }
        } else {
            current_lines.push(trimmed);
            if let Some(label) = &current_label {
                let end_marker = format!("-----END {label}-----");
                if trimmed == end_marker {
                    blocks.push((label.clone(), current_lines.join("\n")));
                    current_label = None;
                    current_lines.clear();
                }
            }
        }
    }
    blocks
}

#[tauri::command]
pub(crate) fn dev_toolbox_rsa_read_key_files(
    paths: Vec<String>,
) -> PlatformResult<DevToolboxRsaKeyFilesResult> {
    if paths.is_empty() {
        return Err("未收到可识别的密钥文件".into());
    }
    if paths.len() > RSA_KEY_FILE_MAX_COUNT {
        return Err(format!("单次最多拖入 {RSA_KEY_FILE_MAX_COUNT} 个文件").into());
    }

    let mut key_algorithm: Option<String> = None;
    let mut public_key_pem: Option<String> = None;
    let mut private_key_pem: Option<String> = None;
    let mut key_bits: Option<i64> = None;
    let mut public_file: Option<String> = None;
    let mut private_file: Option<String> = None;
    let mut warnings: Vec<String> = Vec::new();

    for raw_path in paths {
        let trimmed_path = raw_path.trim();
        if trimmed_path.is_empty() {
            continue;
        }
        let path = std::path::Path::new(trimmed_path);
        let file_name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("文件")
            .to_string();
        let meta = match std::fs::metadata(path) {
            Ok(meta) => meta,
            Err(_) => {
                warnings.push(format!("{file_name}：无法读取文件信息"));
                continue;
            }
        };
        if !meta.is_file() {
            warnings.push(format!("{file_name}：不是普通文件，已跳过"));
            continue;
        }
        if meta.len() > RSA_KEY_FILE_MAX_BYTES {
            warnings.push(format!("{file_name}：文件超过 256 KB，已跳过"));
            continue;
        }
        let content = match std::fs::read_to_string(path) {
            Ok(text) => text.trim_start_matches('\u{feff}').to_string(),
            Err(_) => {
                warnings.push(format!("{file_name}：不是 UTF-8 文本文件，已跳过"));
                continue;
            }
        };

        let blocks = extract_pem_blocks(&content);
        let mut matched_this_file = false;
        if !blocks.is_empty() {
            for (label, block) in blocks {
                let upper = label.to_ascii_uppercase();
                if upper == "ENCRYPTED PRIVATE KEY" || block.contains("ENCRYPTED") {
                    warnings.push(format!(
                        "{file_name}：暂不支持带口令加密的私钥 PEM，请先解密为明文 PKCS#8 / PKCS#1"
                    ));
                    continue;
                }
                if upper == "PUBLIC KEY" || upper == "RSA PUBLIC KEY" {
                    if let Ok(pub_key) = parse_rsa_public_key_pem(&block) {
                        public_key_pem = Some(block);
                        public_file = Some(file_name.clone());
                        key_algorithm = Some("rsa".to_string());
                        if let Some(bits) = supported_rsa_bits(pub_key.size() * 8) {
                            key_bits = Some(bits);
                        }
                        matched_this_file = true;
                    } else if upper == "PUBLIC KEY" {
                        if let Some(alg) = detect_ecc_public_key_algorithm(&block) {
                            public_key_pem = Some(block);
                            public_file = Some(file_name.clone());
                            key_algorithm = Some(alg.to_string());
                            key_bits = normalize_asymmetric_key_bits(alg, 0).ok();
                            matched_this_file = true;
                        } else {
                            warnings.push(format!("{file_name}：公钥 PEM 格式无效或非支持的 RSA / 椭圆曲线公钥"));
                        }
                    } else {
                        warnings.push(format!("{file_name}：公钥 PEM 格式无效或非支持的 RSA / 椭圆曲线公钥"));
                    }
                    continue;
                }
                if upper == "PRIVATE KEY" || upper == "RSA PRIVATE KEY" {
                    if let Ok(priv_key) = parse_rsa_private_key_pem(&block) {
                        private_key_pem = Some(block);
                        private_file = Some(file_name.clone());
                        key_algorithm = Some("rsa".to_string());
                        if let Some(bits) = supported_rsa_bits(priv_key.size() * 8) {
                            key_bits = Some(bits);
                        }
                        matched_this_file = true;
                    } else if upper == "PRIVATE KEY" {
                        if let Some(alg) = detect_ecc_private_key_algorithm(&block) {
                            private_key_pem = Some(block);
                            private_file = Some(file_name.clone());
                            key_algorithm = Some(alg.to_string());
                            key_bits = normalize_asymmetric_key_bits(alg, 0).ok();
                            matched_this_file = true;
                        } else {
                            warnings.push(format!("{file_name}：私钥 PEM 格式无效或非支持的 RSA / 椭圆曲线私钥（椭圆曲线请使用 PKCS#8 PRIVATE KEY）"));
                        }
                    } else {
                        warnings.push(format!("{file_name}：私钥 PEM 格式无效或非支持的 RSA / 椭圆曲线私钥"));
                    }
                    continue;
                }
                if upper == "EC PRIVATE KEY" {
                    warnings.push(format!(
                        "{file_name}：检测到 SEC1 EC PRIVATE KEY，请转换为 PKCS#8 格式（openssl pkcs8 -topk8 -nocrypt）后导入"
                    ));
                    continue;
                }
                if upper == "CERTIFICATE" {
                    warnings.push(format!(
                        "{file_name}：检测到 X.509 证书，请导入公钥 PEM（PUBLIC KEY）或私钥 PEM（PRIVATE KEY）"
                    ));
                }
            }
        } else {
            // 兼容对接方常见的裸 Base64 密钥文本（无 -----BEGIN ...----- 头尾）
            let compact: String = content.chars().filter(|ch| !ch.is_whitespace()).collect();
            if compact.len() >= 40 && BASE64_STANDARD.decode(compact.as_bytes()).is_ok() {
                let pub_candidates = [
                    wrap_pem_block("PUBLIC KEY", &compact),
                    wrap_pem_block("RSA PUBLIC KEY", &compact),
                ];
                let priv_candidates = [
                    wrap_pem_block("PRIVATE KEY", &compact),
                    wrap_pem_block("RSA PRIVATE KEY", &compact),
                ];
                for candidate in pub_candidates {
                    if let Ok(pub_key) = parse_rsa_public_key_pem(&candidate) {
                        public_key_pem = Some(candidate);
                        public_file = Some(file_name.clone());
                        key_algorithm = Some("rsa".to_string());
                        if let Some(bits) = supported_rsa_bits(pub_key.size() * 8) {
                            key_bits = Some(bits);
                        }
                        matched_this_file = true;
                        break;
                    } else if let Some(alg) = detect_ecc_public_key_algorithm(&candidate) {
                        public_key_pem = Some(candidate);
                        public_file = Some(file_name.clone());
                        key_algorithm = Some(alg.to_string());
                        key_bits = normalize_asymmetric_key_bits(alg, 0).ok();
                        matched_this_file = true;
                        break;
                    }
                }
                if !matched_this_file {
                    for candidate in priv_candidates {
                        if let Ok(priv_key) = parse_rsa_private_key_pem(&candidate) {
                            private_key_pem = Some(candidate);
                            private_file = Some(file_name.clone());
                            key_algorithm = Some("rsa".to_string());
                            if let Some(bits) = supported_rsa_bits(priv_key.size() * 8) {
                                key_bits = Some(bits);
                            }
                            matched_this_file = true;
                            break;
                        } else if let Some(alg) = detect_ecc_private_key_algorithm(&candidate) {
                            private_key_pem = Some(candidate);
                            private_file = Some(file_name.clone());
                            key_algorithm = Some(alg.to_string());
                            key_bits = normalize_asymmetric_key_bits(alg, 0).ok();
                            matched_this_file = true;
                            break;
                        }
                    }
                }
            }
        }

        if !matched_this_file && !warnings.iter().any(|w| w.starts_with(&format!("{file_name}："))) {
            warnings.push(format!("{file_name}：未识别到有效的 RSA / 椭圆曲线公钥或私钥内容"));
        }
    }

    if public_key_pem.is_none() && private_key_pem.is_none() {
        let message = if warnings.is_empty() {
            "未识别到有效的 RSA / 椭圆曲线公钥或私钥 PEM 文件".to_string()
        } else {
            warnings.join("；")
        };
        return Err(message.into());
    }

    Ok(DevToolboxRsaKeyFilesResult {
        key_algorithm,
        public_key_pem,
        private_key_pem,
        key_bits,
        public_file,
        private_file,
        warnings,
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

const PORT_SCAN_TIMEOUT_MS: u64 = 3000;
const PORT_SCAN_MAX_PORTS: usize = 256;
const PORT_SCAN_MAX_CONCURRENCY: usize = 32;
const TUNNEL_CANARY_TIMEOUT_MS: u64 = 350;
const TUNNEL_CACHE_TTL_SECS: u64 = 15;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DevToolboxPortScanItem {
    pub port: u16,
    pub status: String,
    pub response_time_ms: Option<u64>,
    pub resolved_ip: Option<String>,
    pub tunnel_suspected: Option<bool>,
    pub detail: Option<String>,
}

fn is_fake_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            a == 198 && (b == 18 || b == 19)
        }
        IpAddr::V6(_) => false,
    }
}

fn is_non_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_multicast()
                || v4.is_broadcast()
                || v4.is_unspecified()
        }
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unspecified() || v6.is_multicast(),
    }
}

async fn detect_tunnel_interception(ip: IpAddr) -> bool {
    if is_fake_ip(ip) {
        return true;
    }
    if is_non_public_ip(ip) {
        return false;
    }
    static CACHE: OnceLock<Mutex<HashMap<IpAddr, (Instant, bool)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(&(checked_at, suspected)) = guard.get(&ip) {
            if checked_at.elapsed() < Duration::from_secs(TUNNEL_CACHE_TTL_SECS) {
                return suspected;
            }
        }
    }

    let timeout = Duration::from_millis(TUNNEL_CANARY_TIMEOUT_MS);
    let (r1, r2) = tokio::join!(
        tokio::time::timeout(timeout, tokio::net::TcpStream::connect(SocketAddr::new(ip, 65431))),
        tokio::time::timeout(timeout, tokio::net::TcpStream::connect(SocketAddr::new(ip, 59123))),
    );
    let suspected = matches!(r1, Ok(Ok(_))) && matches!(r2, Ok(Ok(_)));
    if let Ok(mut guard) = cache.lock() {
        guard.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(TUNNEL_CACHE_TTL_SECS));
        guard.insert(ip, (Instant::now(), suspected));
    }
    suspected
}

fn validate_port_scan_host(raw: &str) -> Result<String, String> {
    let host = raw.trim();
    if host.is_empty() {
        return Err("请输入目标主机（IP 或域名）".to_string());
    }
    if host.len() > 253 {
        return Err("目标主机长度超出限制".to_string());
    }
    if !host
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']' | '_'))
    {
        return Err("目标主机只能是 IP 或域名".to_string());
    }
    Ok(host.to_string())
}

#[cfg(windows)]
fn launch_windows_terminal_command(title: &str, exe_name: &str, args: &str) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let system_root = std::env::var_os("SystemRoot")
        .or_else(|| std::env::var_os("windir"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let system32 = system_root.join("System32");
    let cmd_path = system32.join("cmd.exe");
    let exe_path = system32.join(exe_name);
    let cmd_bin = if cmd_path.exists() {
        cmd_path.to_string_lossy().into_owned()
    } else {
        "cmd.exe".to_string()
    };
    let exe_bin = if exe_path.exists() {
        exe_path.to_string_lossy().into_owned()
    } else {
        exe_name.to_string()
    };
    let safe_title = title.replace('"', "");
    let inner = if args.is_empty() {
        format!("\"{exe_bin}\"")
    } else {
        format!("\"{exe_bin}\" {args}")
    };
    // cmd /c start 遇到带引号的可执行路径时必须用 raw_arg，避免 Rust 自动转义为 \" 导致命令无法识别。
    std::process::Command::new(&cmd_bin)
        .raw_arg(format!("/c start \"{safe_title}\" \"{cmd_bin}\" /k {inner}"))
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|_| "无法打开系统命令行窗口".to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) fn dev_toolbox_ping_in_terminal(target: String) -> PlatformResult<()> {
    dev_toolbox_network_tool_in_terminal("ping".to_string(), Some(target))
}

#[tauri::command]
pub(crate) fn dev_toolbox_network_tool_in_terminal(
    tool: String,
    target: Option<String>,
) -> PlatformResult<()> {
    let tool = tool.trim().to_ascii_lowercase();
    match tool.as_str() {
        "ping" => {
            let host = validate_port_scan_host(&target.unwrap_or_default())?;
            #[cfg(windows)]
            {
                return launch_windows_terminal_command(&format!("Ping - {host}"), "ping.exe", &host)
                    .map_err(Into::into);
            }
            #[cfg(target_os = "macos")]
            {
                let script = format!("tell application \"Terminal\" to do script \"ping -c 4 {host}\"");
                std::process::Command::new("osascript")
                    .args(["-e", &script])
                    .spawn()
                    .map_err(|_| "无法打开 Terminal 窗口".to_string())?;
                return Ok(());
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                let _ = host;
                Err("当前系统暂不支持自动打开命令行窗口".to_string().into())
            }
        }
        "flushdns" => {
            #[cfg(windows)]
            {
                return launch_windows_terminal_command("清理本机 DNS 缓存", "ipconfig.exe", "/flushdns")
                    .map_err(Into::into);
            }
            #[cfg(target_os = "macos")]
            {
                let script = "tell application \"Terminal\" to do script \"dscacheutil -flushcache && echo DNS cache flushed\"";
                std::process::Command::new("osascript")
                    .args(["-e", script])
                    .spawn()
                    .map_err(|_| "无法打开 Terminal 窗口".to_string())?;
                return Ok(());
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                Err("当前系统暂不支持自动打开命令行窗口".to_string().into())
            }
        }
        "tracert" => {
            let host = validate_port_scan_host(&target.unwrap_or_default())?;
            #[cfg(windows)]
            {
                return launch_windows_terminal_command(&format!("路由追踪 - {host}"), "tracert.exe", &host)
                    .map_err(Into::into);
            }
            #[cfg(target_os = "macos")]
            {
                let script = format!("tell application \"Terminal\" to do script \"traceroute {host}\"");
                std::process::Command::new("osascript")
                    .args(["-e", &script])
                    .spawn()
                    .map_err(|_| "无法打开 Terminal 窗口".to_string())?;
                return Ok(());
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                let _ = host;
                Err("当前系统暂不支持自动打开命令行窗口".to_string().into())
            }
        }
        _ => Err("不支持的网络诊断命令".to_string().into()),
    }
}

#[tauri::command]
pub(crate) async fn dev_toolbox_port_scan(
    host: String,
    ports: Vec<u16>,
) -> PlatformResult<Vec<DevToolboxPortScanItem>> {
    let host = validate_port_scan_host(&host)?;
    if ports.is_empty() {
        return Err("请输入至少一个端口（1-65535）".to_string().into());
    }
    let mut unique_ports = ports;
    unique_ports.sort_unstable();
    unique_ports.dedup();
    if unique_ports.len() > PORT_SCAN_MAX_PORTS {
        return Err(format!("单次最多扫描 {PORT_SCAN_MAX_PORTS} 个端口").into());
    }
    if unique_ports.iter().any(|port| *port == 0) {
        return Err("端口范围必须为 1-65535".to_string().into());
    }

    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
        .await
        .map_err(|_| "无法解析目标主机，请检查 IP 或域名".to_string())?
        .collect();
    if addrs.is_empty() {
        return Err("无法解析目标主机，请检查 IP 或域名".to_string().into());
    }

    let addrs = Arc::new(addrs);
    let semaphore = Arc::new(Semaphore::new(PORT_SCAN_MAX_CONCURRENCY));
    let mut tasks = JoinSet::new();
    for port in unique_ports {
        let addrs = Arc::clone(&addrs);
        let semaphore = Arc::clone(&semaphore);
        tasks.spawn(async move {
            let _permit = semaphore.acquire_owned().await.ok();
            let started = Instant::now();
            let mut saw_closed = false;
            for addr in addrs.iter() {
                let target = SocketAddr::new(addr.ip(), port);
                let attempt = tokio::time::timeout(
                    Duration::from_millis(PORT_SCAN_TIMEOUT_MS),
                    tokio::net::TcpStream::connect(target),
                )
                .await;
                match attempt {
                    Ok(Ok(_stream)) => {
                        let elapsed = started.elapsed().as_millis() as u64;
                        let tunnel_suspected = detect_tunnel_interception(addr.ip()).await;
                        let detail = if is_fake_ip(addr.ip()) {
                            Some("Fake-IP 网段 (198.18.0.0/15)，由代理客户端接管".to_string())
                        } else if tunnel_suspected {
                            Some("疑似本机 TUN/透明代理接管 TCP 握手".to_string())
                        } else {
                            None
                        };
                        return DevToolboxPortScanItem {
                            port,
                            status: "open".to_string(),
                            response_time_ms: Some(elapsed),
                            resolved_ip: Some(addr.ip().to_string()),
                            tunnel_suspected: if tunnel_suspected { Some(true) } else { None },
                            detail,
                        };
                    }
                    Ok(Err(error)) => {
                        if error.kind() != std::io::ErrorKind::TimedOut {
                            saw_closed = true;
                        }
                    }
                    Err(_) => {}
                }
            }
            DevToolboxPortScanItem {
                port,
                status: if saw_closed {
                    "closed".to_string()
                } else {
                    "timeout".to_string()
                },
                response_time_ms: None,
                resolved_ip: addrs.first().map(|a| a.ip().to_string()),
                tunnel_suspected: None,
                detail: None,
            }
        });
    }

    let mut results = Vec::with_capacity(tasks.len());
    while let Some(joined) = tasks.join_next().await {
        results.push(joined.map_err(|_| "端口扫描任务执行失败".to_string())?);
    }
    results.sort_by_key(|item| item.port);
    Ok(results)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DevToolboxSiteLinkedAccount {
    pub id: i64,
    pub account_name: String,
    pub cloud_type: String,
    pub group_name: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DevToolboxSitePanelMatch {
    pub panel_id: i64,
    pub panel_name: String,
    pub panel_url: String,
    pub group_name: Option<String>,
    pub panel_status: String,
    pub matched_site_name: Option<String>,
    pub matched_domains: Vec<String>,
    pub match_source: String,
    pub linked_accounts: Vec<DevToolboxSiteLinkedAccount>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DevToolboxSiteOwnership {
    pub domain: String,
    pub panels: Vec<DevToolboxSitePanelMatch>,
    pub accounts: Vec<DevToolboxSiteLinkedAccount>,
}

fn normalize_site_domain(value: &str) -> String {
    value
        .trim()
        .trim_start_matches("*.")
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

fn site_domain_matches(query: &str, candidate: &str) -> bool {
    let query = normalize_site_domain(query);
    let candidate = normalize_site_domain(candidate);
    if query.is_empty() || candidate.is_empty() {
        return false;
    }
    query == candidate
        || query.ends_with(&format!(".{candidate}"))
        || candidate.ends_with(&format!(".{query}"))
}

fn panel_url_host(panel_url: &str) -> String {
    let rest = panel_url.split("://").nth(1).unwrap_or(panel_url);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = if authority.starts_with('[') {
        authority[1..].split(']').next().unwrap_or("")
    } else {
        authority.split(':').next().unwrap_or("")
    };
    host.trim().trim_end_matches('.').to_ascii_lowercase()
}

fn db_table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [name],
        |row| row.get::<_, bool>(0),
    )
    .unwrap_or(false)
}

fn linked_account_row(account: DevToolboxSiteLinkedAccount) -> DevToolboxSiteLinkedAccount {
    account
}

fn panel_account(
    conn: &Connection,
    account_id: i64,
) -> Option<DevToolboxSiteLinkedAccount> {
    if !db_table_exists(conn, "cloud_accounts") {
        return None;
    }
    conn.query_row(
        "SELECT id,account_name,cloud_type,group_name FROM cloud_accounts WHERE id=?1 AND deleted_at IS NULL",
        [account_id],
        |row| {
            Ok(linked_account_row(DevToolboxSiteLinkedAccount {
                id: row.get(0)?,
                account_name: row.get(1)?,
                cloud_type: row.get(2)?,
                group_name: row.get(3)?,
                source: "panel".to_string(),
            }))
        },
    )
    .optional()
    .ok()
    .flatten()
}

fn managed_host_accounts(
    conn: &Connection,
    host: &str,
    source_asset_key: Option<&str>,
) -> Vec<DevToolboxSiteLinkedAccount> {
    if !db_table_exists(conn, "managed_hosts") || !db_table_exists(conn, "cloud_accounts") {
        return Vec::new();
    }
    let mut accounts = Vec::new();
    if let Some(asset_key) = source_asset_key.map(str::trim).filter(|value| !value.is_empty()) {
        let query = "SELECT DISTINCT a.id,a.account_name,a.cloud_type,a.group_name FROM managed_hosts h JOIN cloud_accounts a ON a.id=h.source_account_id WHERE h.deleted_at IS NULL AND a.deleted_at IS NULL AND h.source_asset_key=?1 ORDER BY a.id LIMIT 3";
        if let Ok(mut statement) = conn.prepare(query) {
            if let Ok(rows) = statement.query_map([asset_key], |row| {
                Ok(linked_account_row(DevToolboxSiteLinkedAccount {
                    id: row.get(0)?,
                    account_name: row.get(1)?,
                    cloud_type: row.get(2)?,
                    group_name: row.get(3)?,
                    source: "managedHost".to_string(),
                }))
            }) {
                accounts.extend(rows.flatten());
            }
        }
    }
    if accounts.is_empty() && !host.is_empty() {
        let query = "SELECT DISTINCT a.id,a.account_name,a.cloud_type,a.group_name FROM managed_hosts h JOIN cloud_accounts a ON a.id=h.source_account_id WHERE h.deleted_at IS NULL AND a.deleted_at IS NULL AND lower(h.host)=?1 ORDER BY a.id LIMIT 3";
        if let Ok(mut statement) = conn.prepare(query) {
            if let Ok(rows) = statement.query_map([host], |row| {
                Ok(linked_account_row(DevToolboxSiteLinkedAccount {
                    id: row.get(0)?,
                    account_name: row.get(1)?,
                    cloud_type: row.get(2)?,
                    group_name: row.get(3)?,
                    source: "managedHost".to_string(),
                }))
            }) {
                accounts.extend(rows.flatten());
            }
        }
    }
    accounts
}

fn domain_asset_accounts(
    conn: &Connection,
    domain: &str,
) -> Vec<DevToolboxSiteLinkedAccount> {
    if !db_table_exists(conn, "cloud_assets") || !db_table_exists(conn, "cloud_accounts") {
        return Vec::new();
    }
    let query = "WITH assets AS (
            SELECT c.asset_key, a.id AS account_id, a.account_name, a.cloud_type, a.group_name,
                   CASE WHEN json_valid(c.payload_json) THEN c.payload_json ELSE '{}' END AS data
            FROM cloud_assets c JOIN cloud_accounts a ON a.id=c.account_id
            WHERE a.deleted_at IS NULL
        ), names AS (
            SELECT account_id, account_name, cloud_type, group_name, asset_key,
                   coalesce(nullif(json_extract(data,'$.DomainName'),''), nullif(json_extract(data,'$.SiteName'),''),
                            nullif(json_extract(data,'$.ZoneName'),''), nullif(json_extract(data,'$.domain'),''),
                            nullif(json_extract(data,'$.name'),''), nullif(json_extract(data,'$.Name'),''), asset_key) AS label
            FROM assets
        ), domains AS (
            SELECT *, rtrim(lower(label), '.') AS host FROM names
        )
        SELECT DISTINCT account_id, account_name, cloud_type, group_name FROM domains
        WHERE length(host)>0 AND (host=?1
            OR substr(host, -length(?1)-1)='.' || ?1
            OR substr(?1, -length(host)-1)='.' || host)
        ORDER BY account_name LIMIT 10";
    let Ok(mut statement) = conn.prepare(query) else {
        return Vec::new();
    };
    let Ok(rows) = statement.query_map([domain], |row| {
        Ok(linked_account_row(DevToolboxSiteLinkedAccount {
            id: row.get(0)?,
            account_name: row.get(1)?,
            cloud_type: row.get(2)?,
            group_name: row.get(3)?,
            source: "domainAsset".to_string(),
        }))
    }) else {
        return Vec::new();
    };
    rows.flatten().collect()
}

#[derive(Default)]
struct PanelOwnershipAccumulator {
    panel_id: i64,
    panel_name: String,
    panel_url: String,
    group_name: Option<String>,
    panel_status: String,
    source_account_id: Option<i64>,
    source_asset_key: Option<String>,
    matched_site_name: Option<String>,
    matched_domains: Vec<String>,
    matched_by_site: bool,
}

#[tauri::command]
pub(crate) fn dev_toolbox_lookup_site_ownership(
    domain: String,
    resolved_ips: Option<Vec<String>>,
) -> PlatformResult<DevToolboxSiteOwnership> {
    let domain = normalize_site_domain(&domain);
    if domain.is_empty() || domain.len() > 253 {
        return Err("域名格式无效".to_string().into());
    }
    let resolved_ips: Vec<String> = resolved_ips
        .unwrap_or_default()
        .into_iter()
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty() && value.len() <= 64)
        .take(32)
        .collect();
    let conn = open_db()?;

    let mut panels: Vec<DevToolboxSitePanelMatch> = Vec::new();
    if db_table_exists(&conn, "panel_connections") {
        let has_links = db_table_exists(&conn, "certificate_source_links");
        let query = if has_links {
            "SELECT p.id,p.name,p.panel_url,p.group_name,p.status,p.source_account_id,p.source_asset_key,l.site_name,l.site_domains_json FROM panel_connections p LEFT JOIN certificate_source_links l ON l.panel_id=p.id WHERE p.deleted_at IS NULL ORDER BY p.sort_order ASC,p.name COLLATE NOCASE,l.id"
        } else {
            "SELECT p.id,p.name,p.panel_url,p.group_name,p.status,p.source_account_id,p.source_asset_key,NULL,NULL FROM panel_connections p WHERE p.deleted_at IS NULL ORDER BY p.sort_order ASC,p.name COLLATE NOCASE"
        };
        let mut accumulators: Vec<PanelOwnershipAccumulator> = Vec::new();
        if let Ok(mut statement) = conn.prepare(query) {
            let rows = statement.query_map([], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<String>>(8)?,
                ))
            });
            if let Ok(rows) = rows {
                for row in rows.flatten() {
                    let (id, name, url, group_name, status, source_account_id, source_asset_key, site_name, site_domains_json) = row;
                    let index = match accumulators.iter().position(|item| item.panel_id == id) {
                        Some(index) => index,
                        None => {
                            accumulators.push(PanelOwnershipAccumulator {
                                panel_id: id,
                                panel_name: name,
                                panel_url: url,
                                group_name,
                                panel_status: status,
                                source_account_id,
                                source_asset_key,
                                ..Default::default()
                            });
                            accumulators.len() - 1
                        }
                    };
                    let entry = &mut accumulators[index];
                    if site_name
                        .as_deref()
                        .is_some_and(|candidate| site_domain_matches(&domain, candidate))
                    {
                        if !entry.matched_by_site {
                            entry.matched_site_name = site_name.clone();
                            entry.matched_by_site = true;
                        }
                    }
                    if let Some(json) = site_domains_json {
                        if let Ok(domains) = serde_json::from_str::<Vec<String>>(&json) {
                            for candidate in domains {
                                if site_domain_matches(&domain, &candidate) {
                                    let normalized = normalize_site_domain(&candidate);
                                    if !normalized.is_empty() && !entry.matched_domains.contains(&normalized) {
                                        entry.matched_domains.push(normalized);
                                    }
                                    entry.matched_by_site = true;
                                    if entry.matched_site_name.is_none() {
                                        entry.matched_site_name = Some(site_name.clone().unwrap_or_default());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        for accumulator in accumulators {
            let host = panel_url_host(&accumulator.panel_url);
            let host_match = !host.is_empty()
                && (host == domain
                    || host.ends_with(&format!(".{domain}"))
                    || resolved_ips.iter().any(|ip| ip == &host));
            if !accumulator.matched_by_site && !host_match {
                continue;
            }
            let mut linked_accounts = Vec::new();
            if let Some(account_id) = accumulator.source_account_id {
                if let Some(account) = panel_account(&conn, account_id) {
                    linked_accounts.push(account);
                }
            }
            if linked_accounts.is_empty() {
                linked_accounts.extend(managed_host_accounts(
                    &conn,
                    &host,
                    accumulator.source_asset_key.as_deref(),
                ));
            }
            panels.push(DevToolboxSitePanelMatch {
                panel_id: accumulator.panel_id,
                panel_name: accumulator.panel_name,
                panel_url: accumulator.panel_url,
                group_name: accumulator.group_name,
                panel_status: accumulator.panel_status,
                matched_site_name: accumulator.matched_site_name.filter(|value| !value.trim().is_empty()),
                matched_domains: accumulator.matched_domains,
                match_source: if accumulator.matched_by_site { "siteDomain" } else { "panelHost" }.to_string(),
                linked_accounts,
            });
            if panels.len() >= 20 {
                break;
            }
        }
    }

    let mut accounts: Vec<DevToolboxSiteLinkedAccount> = Vec::new();
    let mut seen_accounts = std::collections::HashSet::new();
    for panel in &panels {
        for account in &panel.linked_accounts {
            if seen_accounts.insert(account.id) {
                accounts.push(account.clone());
            }
        }
    }
    for account in domain_asset_accounts(&conn, &domain) {
        if seen_accounts.insert(account.id) {
            accounts.push(account);
        }
    }
    accounts.truncate(20);

    Ok(DevToolboxSiteOwnership { domain, panels, accounts })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DevToolboxPepperArgon2HashResult {
    pub mixed_hex: String,
    pub hash: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DevToolboxPepperArgon2VerifyResult {
    pub valid: bool,
    pub mixed_hex: String,
    pub detail: String,
}

fn compute_pepper_hmac_sha256_hex(
    card_no: &str,
    password: &str,
    pepper: &str,
    separator: &str,
) -> Result<String, String> {
    if pepper.is_empty() {
        return Err("Pepper 密钥不能为空".to_string());
    }
    let payload = format!("{}{}{}", card_no, separator, password);
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(pepper.as_bytes())
        .map_err(|e| format!("初始化 HMAC-SHA256 失败: {e}"))?;
    mac.update(payload.as_bytes());
    Ok(hex::encode(mac.finalize().into_bytes()))
}

#[tauri::command]
pub(crate) fn dev_toolbox_pepper_argon2_hash(
    card_no: String,
    password: String,
    pepper: String,
    separator: Option<String>,
) -> PlatformResult<DevToolboxPepperArgon2HashResult> {
    use argon2::{
        password_hash::{rand_core::OsRng, PasswordHasher, SaltString},
        Argon2,
    };

    let sep = separator.unwrap_or_else(|| "|".to_string());
    let mixed_hex = compute_pepper_hmac_sha256_hex(&card_no, &password, &pepper, &sep)?;
    let salt = SaltString::generate(&mut OsRng);
    let hash = Argon2::default()
        .hash_password(mixed_hex.as_bytes(), &salt)
        .map_err(|e| format!("Argon2id 哈希生成失败: {e}"))?
        .to_string();

    Ok(DevToolboxPepperArgon2HashResult { mixed_hex, hash })
}

#[tauri::command]
pub(crate) fn dev_toolbox_pepper_argon2_verify(
    card_no: String,
    password: String,
    pepper: String,
    hash: String,
    separator: Option<String>,
) -> PlatformResult<DevToolboxPepperArgon2VerifyResult> {
    use argon2::{
        password_hash::{PasswordHash, PasswordVerifier},
        Argon2,
    };

    let trimmed_hash = hash.trim();
    if trimmed_hash.is_empty() {
        return Err("待验证的 Argon2id 哈希不能为空".to_string().into());
    }
    let sep = separator.unwrap_or_else(|| "|".to_string());
    let mixed_hex = compute_pepper_hmac_sha256_hex(&card_no, &password, &pepper, &sep)?;
    let parsed_hash =
        PasswordHash::new(trimmed_hash).map_err(|e| format!("Argon2id 哈希格式无效: {e}"))?;
    let valid = Argon2::default()
        .verify_password(mixed_hex.as_bytes(), &parsed_hash)
        .is_ok();
    let detail = if valid {
        "验证通过：输入与目标 Argon2id 哈希匹配".to_string()
    } else {
        "验证失败：卡号、密码、Pepper 或哈希不匹配".to_string()
    };

    Ok(DevToolboxPepperArgon2VerifyResult {
        valid,
        mixed_hex,
        detail,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DevToolboxTlsCertReport {
    domain: String,
    port: u16,
    resolved_ip: Option<String>,
    verified: bool,
    verify_error: Option<String>,
    subject: String,
    issuer: String,
    serial_hex: String,
    not_before: i64,
    not_after: i64,
    days_remaining: i64,
    expired: bool,
    not_yet_valid: bool,
    sans: Vec<String>,
    checked_at: i64,
}

fn validate_tls_domain(raw: &str) -> Result<String, String> {
    let domain = normalize_site_domain(raw);
    if domain.is_empty() || domain.len() > 253 {
        return Err("域名格式无效".to_string());
    }
    if !domain.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') {
        return Err("域名只能包含字母、数字、点或连字符".to_string());
    }
    Ok(domain)
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn handshake_and_extract_cert(
    domain: &str,
    addr: std::net::SocketAddr,
    timeout: std::time::Duration,
    accept_invalid: bool,
) -> Result<Vec<u8>, String> {
    let stream = std::net::TcpStream::connect_timeout(&addr, timeout)
        .map_err(|error| format!("连接 {addr} 失败：{error}"))?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let mut builder = native_tls::TlsConnector::builder();
    if accept_invalid {
        builder.danger_accept_invalid_certs(true);
        builder.danger_accept_invalid_hostnames(true);
    }
    let connector = builder
        .build()
        .map_err(|error| format!("初始化 TLS 连接器失败：{error}"))?;
    let tls_stream = connector
        .connect(domain, stream)
        .map_err(|error| format!("TLS 握手失败：{error}"))?;
    let cert = tls_stream
        .peer_certificate()
        .map_err(|error| format!("读取服务器证书失败：{error}"))?
        .ok_or_else(|| "服务器未返回 TLS 证书".to_string())?;
    cert.to_der()
        .map_err(|error| format!("导出证书 DER 失败：{error}"))
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn handshake_and_extract_cert(
    _domain: &str,
    _addr: std::net::SocketAddr,
    _timeout: std::time::Duration,
    _accept_invalid: bool,
) -> Result<Vec<u8>, String> {
    Err("移动端暂不支持 TLS 证书检测".to_string())
}

#[tauri::command]
pub(crate) async fn dev_toolbox_check_tls_cert(
    domain: String,
    port: Option<u16>,
) -> PlatformResult<DevToolboxTlsCertReport> {
    let domain = validate_tls_domain(&domain)?;
    let port = port.unwrap_or(443);
    if port == 0 {
        return Err("端口须在 1～65535 之间".to_string().into());
    }
    tokio::task::spawn_blocking(move || {
        use std::net::ToSocketAddrs;
        let timeout = std::time::Duration::from_secs(8);
        let addr = (domain.as_str(), port)
            .to_socket_addrs()
            .map_err(|error| format!("DNS 解析失败：{error}"))?
            .next()
            .ok_or_else(|| "未解析到目标 IP 地址".to_string())?;
        let resolved_ip = Some(addr.ip().to_string());

        let (der, verified, verify_error) = match handshake_and_extract_cert(&domain, addr, timeout, false) {
            Ok(bytes) => (bytes, true, None),
            Err(strict_error) => match handshake_and_extract_cert(&domain, addr, timeout, true) {
                Ok(bytes) => (bytes, false, Some(strict_error)),
                Err(_) => return Err(strict_error),
            },
        };

        let (_, parsed) = x509_parser::parse_x509_certificate(&der)
            .map_err(|error| format!("解析 X.509 证书失败：{error}"))?;
        let subject = parsed.subject().to_string();
        let issuer = parsed.issuer().to_string();
        let serial_hex = parsed.raw_serial_as_string();
        let not_before = parsed.validity().not_before.timestamp();
        let not_after = parsed.validity().not_after.timestamp();
        let now = chrono::Utc::now().timestamp();
        let days_remaining = (not_after - now).div_euclid(86400);
        let expired = now > not_after;
        let not_yet_valid = now < not_before;
        let mut sans = Vec::new();
        if let Ok(Some(ext)) = parsed.subject_alternative_name() {
            for name in &ext.value.general_names {
                match name {
                    x509_parser::prelude::GeneralName::DNSName(dns) => sans.push((*dns).to_string()),
                    x509_parser::prelude::GeneralName::IPAddress(bytes) => {
                        if let Ok(arr) = <[u8; 4]>::try_from(*bytes) {
                            sans.push(std::net::Ipv4Addr::from(arr).to_string());
                        } else if let Ok(arr) = <[u8; 16]>::try_from(*bytes) {
                            sans.push(std::net::Ipv6Addr::from(arr).to_string());
                        }
                    }
                    _ => {}
                }
            }
        }
        sans.truncate(32);

        Ok(DevToolboxTlsCertReport {
            domain,
            port,
            resolved_ip,
            verified,
            verify_error,
            subject,
            issuer,
            serial_hex,
            not_before,
            not_after,
            days_remaining,
            expired,
            not_yet_valid,
            sans,
            checked_at: chrono::Utc::now().timestamp_millis(),
        })
    })
    .await
    .map_err(|error| format!("证书检测任务异常：{error}"))?
    .map_err(Into::into)
}

#[tauri::command]
pub(crate) async fn dev_toolbox_read_clipboard_image(
    app: tauri::AppHandle,
) -> PlatformResult<Option<String>> {
    #[cfg(mobile)]
    {
        let _ = app;
        return Ok(None);
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        tokio::task::spawn_blocking(move || -> PlatformResult<Option<String>> {
            use image::{ImageBuffer, Rgba};

            let mut clipboard = match arboard::Clipboard::new() {
                Ok(cb) => cb,
                Err(_) => return Ok(None),
            };
            let clip_image = match clipboard.get_image() {
                Ok(img) => img,
                Err(_) => return Ok(None),
            };
            let width = u32::try_from(clip_image.width)
                .map_err(|_| "剪贴板图片宽度无效".to_string())?;
            let height = u32::try_from(clip_image.height)
                .map_err(|_| "剪贴板图片高度无效".to_string())?;
            if width == 0 || height == 0 {
                return Ok(None);
            }
            if width > 4096 || height > 4096 {
                return Err("图片尺寸不能超过 4096×4096".to_string().into());
            }
            let rgba = clip_image.bytes.into_owned();
            let buffer: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_raw(width, height, rgba)
                .ok_or_else(|| "剪贴板图片像素格式无效".to_string())?;
            let mut png_bytes = std::io::Cursor::new(Vec::new());
            image::DynamicImage::ImageRgba8(buffer)
                .write_to(&mut png_bytes, image::ImageFormat::Png)
                .map_err(|error| format!("编码剪贴板图片失败：{error}"))?;
            let encoded = BASE64_STANDARD.encode(png_bytes.into_inner());
            Ok(Some(format!("data:image/png;base64,{encoded}")))
        })
        .await
        .map_err(|error| format!("读取剪贴板图片任务异常：{error}"))?
    }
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
