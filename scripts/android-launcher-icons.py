"""Regenerate the shared app icons from the maintained SVG sources."""

from pathlib import Path
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "src-tauri/icons"
ANDROID = ICONS / "android"
GENERATED_ANDROID = ROOT / "src-tauri/gen/android/app/src/main/res"


def main():
    npx_cmd = "npx.cmd" if shutil.which("npx.cmd") else "npx"

    # 1. Generate full-bleed iOS AppIcons first into a scratch directory
    # (tauri icon always touches src-tauri/gen/android, so run the manifest
    # pass second so layered Android adaptive icons win).
    ios_cache: list[tuple[str, bytes]] = []
    ios_svg = ICONS / "yunshu-tools-ios.svg"
    if ios_svg.exists():
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp_path = Path(tmp_dir)
            subprocess.run(
                [
                    npx_cmd,
                    "tauri",
                    "icon",
                    str(ios_svg),
                    "--ios-color",
                    "#F5F8FC",
                    "--output",
                    str(tmp_path),
                ],
                cwd=ROOT,
                check=True,
            )
            for source in sorted((tmp_path / "ios").glob("*.png")):
                ios_cache.append((source.name, source.read_bytes()))

    # 2. Generate desktop icons (.ico, .icns, Square*Logo.png, icon.png) and
    # layered Android adaptive icons from icon-manifest.json.
    subprocess.run(
        [
            npx_cmd,
            "tauri",
            "icon",
            str(ICONS / "icon-manifest.json"),
            "--output",
            str(ICONS),
        ],
        cwd=ROOT,
        check=True,
    )

    # Restore full-bleed iOS icons over the framed ones.
    for name, data in ios_cache:
        target = ICONS / "ios" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)

    # 3. Tauri writes Android icons into its generated project. Keep the
    # checked-in launcher resources in sync because mobile-target.mjs copies
    # them at build.
    for pattern in ("mipmap-*/ic_launcher*.png", "values/ic_launcher_background.xml"):
        for source in sorted(GENERATED_ANDROID.glob(pattern)):
            target = ANDROID / source.parent.name / source.name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)

    # Check if Android adaptive XML switched from @color to @mipmap background
    for rel in (
        "mipmap-anydpi-v26/ic_launcher.xml",
        "mipmap-anydpi-v26/ic_launcher_round.xml",
    ):
        gen_xml = GENERATED_ANDROID / rel
        if gen_xml.exists():
            target_xml = ANDROID / rel
            target_xml.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(gen_xml, target_xml)

    # Retain the legacy raster source as a matching preview/compatibility asset.
    shutil.copy2(ICONS / "icon.png", ICONS / "yunshu-tools-source.png")
    # The React sidebar and About page use this public asset, so keep it aligned
    # with the native launcher icon generated from the same maintained SVG.
    shutil.copy2(ICONS / "icon.png", ROOT / "public/cloudhub-logo.png")


if __name__ == "__main__":
    main()
