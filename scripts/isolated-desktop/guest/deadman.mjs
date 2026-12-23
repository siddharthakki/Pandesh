/** Shuts the sandbox down from the inside when its time is up, so it also ends if the program on the host is gone. */
import { spawnSync } from 'node:child_process';
import { userInfo } from 'node:os';

const seconds = Number(process.argv[2]);
if (userInfo().username !== 'WDAGUtilityAccount' || !(seconds > 0)) process.exit(2);
setTimeout(() => { spawnSync('shutdown.exe', ['/s', '/t', '0', '/f'], { stdio: 'ignore' }); }, seconds * 1000);
