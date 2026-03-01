# Windows Support

![Superset Desktop on Windows](application.png)

## Prerequisites

- Windows 10/11 (x64)
- [Bun](https://bun.sh) runtime
- [Git for Windows](https://gitforwindows.org)
- [Node.js](https://nodejs.org) 20+ (for node-gyp native module compilation)
- [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with MSVC v143 workload
- Python 3.x (for node-gyp)

## Development Setup

```bash
git clone https://github.com/superset-sh/superset.git
cd superset
bun install
bun run dev
```

## Building for Windows

```bash
cd apps/desktop
bun run prebuild
bun run build
```

The installer will be at `apps/desktop/release/Superset-<version>-x64.exe`.

## Architecture Notes

- **Shell spawning:** PowerShell (primary), cmd.exe (fallback)
- **PTY backend:** ConPTY via node-pty
- **Native modules:** better-sqlite3, node-pty, @ast-grep/napi, libsql
- **Sound playback:** WPF MediaPlayer via PowerShell (supports MP3/WAV)
- **File paths:** All use `path.join()`/`path.resolve()` — no hardcoded separators
- **Environment vars:** `HOME`→`USERPROFILE`, `SHELL`→`COMSPEC`, `USER`→`USERNAME` fallbacks

## Code Signing (Production)

Set these env vars before building:

- `CSC_LINK` — Path to `.pfx` certificate file (or base64-encoded content)
- `CSC_KEY_PASSWORD` — Certificate password

For EV certificates (hardware tokens):

- `WIN_CSC_LINK` — Path to `.pfx`
- `WIN_CSC_KEY_PASSWORD` — Password

Skip signing with: `CSC_IDENTITY_AUTO_DISCOVERY=false` (default in `build` script).

## Known Limitations

- Release scripts (`create-release.sh`, `release-canary.sh`) require Git Bash or WSL
- Only x64 architecture is targeted (no ARM64 Windows builds)
- Auto-update not yet configured for Windows
