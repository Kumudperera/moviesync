// Runs the Android project's Gradle wrapper on Windows, macOS or Linux:
//   node scripts/gradle.js assembleDebug
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const android = join(dirname(fileURLToPath(import.meta.url)), '..', 'android');
const windows = process.platform === 'win32';
const result = spawnSync(windows ? 'gradlew.bat' : 'sh', windows ? process.argv.slice(2) : ['gradlew', ...process.argv.slice(2)], { cwd: android, stdio: 'inherit', shell: windows });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
