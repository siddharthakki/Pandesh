/**
 * Fake model servers in tests keep idle connections open.
 *
 * Node closes a kept-alive connection after 5 s without a request. On a slow CI machine two model calls of one turn can be that far
 * apart, and a call that goes out just as the server closes the connection fails with ECONNRESET: the turn then has one model
 * call too few (stepCeilingTurn: 59 instead of 60) or ends early (deliverableLedgerPi: PARTLY DONE). Both failed PR #338's CI on
 * 2026-12-22 without any fault in the code under test. A server that sets its own timeout keeps it.
 */
import * as http from 'node:http';

const NODE_DEFAULT_MS = new http.Server().keepAliveTimeout;
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function patientListen(this: http.Server, ...args: unknown[]) {
  if (this.keepAliveTimeout === NODE_DEFAULT_MS) this.keepAliveTimeout = 0; // 0 = no idle limit; close() still ends idle connections
  return (listen as (...a: unknown[]) => http.Server).apply(this, args);
} as typeof http.Server.prototype.listen;
