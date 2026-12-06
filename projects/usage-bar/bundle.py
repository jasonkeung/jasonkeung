#!/usr/bin/env python3
"""Build, test, probe, and bundle UsageBar.app directly with swiftc."""

import argparse
import platform
import plistlib
import shutil
import subprocess
import tempfile
from pathlib import Path


def target_triple() -> str:
    arch = "arm64" if platform.machine() == "arm64" else "x86_64"
    return f"{arch}-apple-macosx14.0"


def build_core(root: Path, build_dir: Path, optimize: bool = True) -> Path:
    build_dir.mkdir(parents=True, exist_ok=True)
    core_sources = sorted(str(p) for p in (root / "Sources/UsageBarCore").glob("*.swift"))
    obj_path = build_dir / "UsageBarCore.o"
    archive_path = build_dir / "libUsageBarCore.a"
    module_path = build_dir / "UsageBarCore.swiftmodule"

    cmd = [
        "swiftc",
        "-O" if optimize else "-Onone",
        "-whole-module-optimization",
        "-parse-as-library",
        "-target",
        target_triple(),
        "-emit-object",
        "-emit-module",
        "-module-name",
        "UsageBarCore",
        "-emit-module-path",
        str(module_path),
        "-o",
        str(obj_path),
        *core_sources,
    ]
    subprocess.run(cmd, cwd=root, check=True)
    if archive_path.exists():
        archive_path.unlink()
    subprocess.run(["ar", "rcs", str(archive_path), str(obj_path)], cwd=root, check=True)
    return archive_path


def run_tests(root: Path, build_dir: Path) -> None:
    archive_path = build_core(root, build_dir, optimize=False)
    test_sources = sorted(str(p) for p in (root / "Tests/UsageBarCoreTests").glob("*.swift"))
    runner = build_dir / "UsageBarCoreTestsRunner"
    cmd = [
        "swiftc",
        "-Onone",
        "-parse-as-library",
        "-DDIRECT_TEST_RUNNER",
        "-target",
        target_triple(),
        "-I",
        str(build_dir),
        *test_sources,
        str(archive_path),
        "-o",
        str(runner),
    ]
    subprocess.run(cmd, cwd=root, check=True)
    subprocess.run([str(runner)], cwd=root, check=True)


def run_probe(root: Path, build_dir: Path) -> None:
    archive_path = build_core(root, build_dir, optimize=False)
    probe_src = """
import Foundation
import UsageBarCore

@main
struct LiveProbe {
    static func main() async {
        print("Codex binary: \\(BinaryLocator.findCodex() ?? "not found")")
        print("Antigravity binary: \\(BinaryLocator.findAntigravity() ?? "not found")")
        async let gpt = fetch(CodexUsageProvider())
        async let agy = fetch(AntigravityUsageProvider())
        let (gptState, agyState) = await (gpt, agy)
        print("Menu bar: \\(UsageFormatting.menuBarText(chatgpt: gptState, antigravity: agyState, style: .compact) ?? "-")")
    }

    static func fetch(_ provider: any UsageFetching) async -> ProviderState {
        do {
            let snap = try await provider.fetch()
            print("\\n=== \\(snap.provider.displayName) (\\(snap.planBadge ?? "—")) \\(snap.accountLabel ?? "") ===")
            for group in snap.groups {
                print("  Group: \\(group.name)")
                for w in group.windows {
                    let reset = w.resetsAt.map { UsageFormatting.relativeReset(from: Date(), to: $0) } ?? "full"
                    print("    - \\(w.label): \\(w.roundedPercent)% left (\\(reset))")
                }
            }
            if let rc = snap.resetCredits {
                print("  Reset credits: \\(rc.availableCount)")
            }
            return .loaded(snap)
        } catch {
            print("\\n=== \\(provider.provider.displayName) ERROR: \\(error.localizedDescription) ===")
            return .error(error.localizedDescription, lastSnapshot: nil)
        }
    }
}
"""
    with tempfile.TemporaryDirectory(prefix="usagebar-probe-") as tmp:
        src_path = Path(tmp) / "probe.swift"
        src_path.write_text(probe_src, encoding="utf-8")
        probe_bin = build_dir / "UsageBarProbe"
        subprocess.run(
            [
                "swiftc",
                "-Onone",
                "-parse-as-library",
                "-target",
                target_triple(),
                "-I",
                str(build_dir),
                str(src_path),
                str(archive_path),
                "-o",
                str(probe_bin),
            ],
            cwd=root,
            check=True,
        )
        subprocess.run([str(probe_bin)], cwd=root, check=True)


def build_app(root: Path, build_dir: Path, output: Path, install: bool) -> None:
    archive_path = build_core(root, build_dir, optimize=True)
    app_sources = sorted(str(p) for p in (root / "Sources/UsageBar").glob("*.swift"))
    executable = build_dir / "UsageBar"

    cmd = [
        "swiftc",
        "-O",
        "-parse-as-library",
        "-target",
        target_triple(),
        "-I",
        str(build_dir),
        *app_sources,
        str(archive_path),
        "-framework",
        "AppKit",
        "-framework",
        "SwiftUI",
        "-framework",
        "ServiceManagement",
        "-o",
        str(executable),
    ]
    subprocess.run(cmd, cwd=root, check=True)

    app_path = output if output.is_absolute() else (root / output)
    if app_path.exists():
        shutil.rmtree(app_path)

    contents = app_path / "Contents"
    macos_dir = contents / "MacOS"
    macos_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(executable, macos_dir / "UsageBar")

    info = {
        "CFBundleDevelopmentRegion": "en",
        "CFBundleDisplayName": "UsageBar",
        "CFBundleExecutable": "UsageBar",
        "CFBundleIdentifier": "com.jasonkeung.usagebar",
        "CFBundleInfoDictionaryVersion": "6.0",
        "CFBundleName": "UsageBar",
        "CFBundlePackageType": "APPL",
        "CFBundleShortVersionString": "0.1.0",
        "CFBundleVersion": "1",
        "LSMinimumSystemVersion": "14.0",
        "LSUIElement": True,
        "NSHighResolutionCapable": True,
    }
    with (contents / "Info.plist").open("wb") as handle:
        plistlib.dump(info, handle)

    subprocess.run(
        ["codesign", "--force", "--deep", "--sign", "-", str(app_path)],
        check=True,
    )
    size_kb = (macos_dir / "UsageBar").stat().st_size // 1024
    print(f"Built {app_path} ({size_kb} KB binary)")

    if install:
        dest = Path("/Applications/UsageBar.app")
        if dest.exists():
            shutil.rmtree(dest)
        shutil.copytree(app_path, dest)
        print(f"Installed {dest}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build, test, or bundle UsageBar.app")
    parser.add_argument(
        "--output",
        type=Path,
        default=Path(".build/UsageBar.app"),
        help="Destination .app bundle path (default: .build/UsageBar.app)",
    )
    parser.add_argument(
        "--install",
        action="store_true",
        help="Also copy the built app to /Applications/UsageBar.app",
    )
    parser.add_argument(
        "--test",
        action="store_true",
        help="Run UsageBarCore unit tests",
    )
    parser.add_argument(
        "--probe",
        action="store_true",
        help="Run a live probe against local Codex and Antigravity CLIs",
    )
    args = parser.parse_args()

    root = Path(__file__).resolve().parent
    build_dir = root / ".build/swiftc"

    if args.test:
        run_tests(root, build_dir)
    if args.probe:
        run_probe(root, build_dir)
    if not args.test and not args.probe:
        build_app(root, build_dir, args.output, args.install)
    elif args.install:
        build_app(root, build_dir, args.output, args.install)


if __name__ == "__main__":
    main()
