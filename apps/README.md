# GENESIS Node companion apps · v0.1.0 preview

These are native launchers, not a port of the consensus engine. They use the real, existing GENESIS Node v0.1.2-alpha via WSL (Windows x64) or Termux (Android). Both use a new, separate local ledger at `~/.genesis-app-ledger-v1`. The engine lives at `~/genesis-app-engine-v0.1.2`. No production files are migrated, no server is changed, and neither application stores wallet keys. Testnet GEN has no promised monetary value.

## Build

The GitHub Actions workflow `Build GENESIS companion apps` compiles a Windows portable EXE and an Android debug-signed APK when this patch is pushed to `apps-preview`. Download the two artifacts from the Actions run; extract each ZIP to obtain the binary and its SHA-256 checksum. Compilation and real-device tests are pending. Do not advertise either as a stable release. The Windows executable is unsigned; the Android debug key is not a durable release signing identity. Subsequent debug builds may need an uninstall before reinstalling. A production build needs controlled signing keys, independent review, and compatibility testing.

## Windows (x64)

1. In administrator PowerShell run `wsl --install -d Ubuntu`, restart, open Ubuntu, and create a Linux user. The app uses the default WSL distribution; set it to Ubuntu using `wsl --set-default Ubuntu` if needed (check the actual name with `wsl -l -q`).
2. In Ubuntu install prerequisites:
   ```bash
   sudo apt update
   sudo apt install -y git curl ca-certificates util-linux coreutils
   git clone --depth 1 --branch v0.40.3 https://github.com/nvm-sh/nvm.git ~/.nvm
   source ~/.nvm/nvm.sh
   nvm install 26
   node --version
   ```
   If NVM already exists, skip the clone. Node.js must be >=26.13.0, as required by the existing engine. The launcher loads `~/.nvm/nvm.sh` if available.
3. Start `GENESIS-Node.exe`. Click **Install engine**, then **Check engine**, then **Sync once**. Inspect actual exit codes and ledger output in the app. **Run continuously** opens a WSL console; use Ctrl+C there to stop. First synchronization may take time depending on chain length and network.

## Android

Use a spare test device rather than a device holding production wallets or VPS SSH keys. This APK uses Termux's documented RUN_COMMAND permission, which grants broad command-execution access as the Termux user. Only install a build you trust. It does not request network access itself; the engine in Termux connects to the network. Do not grant this permission to unrelated apps. See https://github.com/termux/termux-app/wiki/RUN_COMMAND-Intent .

1. Install Termux from its official distribution, then in Termux:
   ```bash
   pkg update
   pkg install git nodejs coreutils util-linux
   node --version
   ```
   Node.js must meet the engine's >=26.13.0 requirement. Do not replace a working production runtime just for this test.
2. Manually edit `~/.termux/termux.properties` to set `allow-external-apps=true` (create the file/directory if missing; preserve other settings and remove conflicting duplicate settings), then run `termux-reload-settings`.
3. Install the APK built by your repository's Actions workflow. Grant GENESIS Node the Termux command permission in Android Settings > Apps > GENESIS Node > Permissions (may be under Additional permissions). If this permission is not available, stop and inspect rather than changing other security settings.
4. Open GENESIS Node, tap **Install engine** and approve. A Termux console opens. After tests pass, return to the app and tap **Sync once** or **Run continuously**. The console shows real verification results. Stop with Ctrl+C in that console. Revoke the permission and disable `allow-external-apps` when finished testing if not needed by another trusted integration.

## What the first preview does

- Installs the tagged alpha engine from the public repository, checking its announced seven-character commit prefix (sanity check only, not a signed release verification).
- Uses `npm ci --ignore-scripts` with the existing release lockfile and runs its existing tests.
- Starts the existing launcher, which independently validates blocks using the fixed bootstrap trust parameters and Linux process locks.
- Does not silently erase or replace an existing app ledger or engine. Installation is staged under a private temporary directory and serialized by `flock`.
- Windows streams one-shot output; Android opens Termux to display output. No fabricated height or connection status.

## Acceptance checklist (not yet performed)

- Both build jobs succeed and produce their binary artifacts; SHA-256 sidecars match.
- Fresh Windows WSL and spare Android device install the release, pass tests, and complete first catch-up.
- The clients independently report matching height, tip hash, work and supply at a common height; each uses its own data directory.
- Stop continuous mode gracefully and restart. Verify persisted state, new block catch-up, and failure on a second writer to the same ledger.
- Test network loss/reconnection and certificate failure. Do not bypass authentication.
- Review dependencies, unsigned/debug signing limitations and app permission implications before wider distribution.

## Limitations

Neither binary is standalone: WSL or Termux and Node.js are prerequisites. This is not a wallet, miner, P2P relay or mainnet application. The pinned reader is a single bootstrap, and the underlying engine still has a finite synchronization limit and no automatic fork recovery in this client. Platform-native packaging will require porting and testing file locking, durability and child process execution, or replacing those facilities with equivalent platform-native ones. This patch does not change the consensus or storage implementation.
