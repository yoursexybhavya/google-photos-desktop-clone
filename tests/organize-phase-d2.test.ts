import assert from 'node:assert/strict';
import { resolveHelperBinary, StdioMacPlatformBridge } from '../src/main/platform/platform-factory';

async function testSwiftDeviceImporterRpc(): Promise<void> {
  const bridge = new StdioMacPlatformBridge(resolveHelperBinary());
  try {
    const devices = await bridge.listConnectedDevices();
    assert.ok(Array.isArray(devices), 'listConnectedDevices must return array');
    const ping = await bridge.ping();
    assert.equal(ping.pong, true, 'helper daemon remains responsive after ImageCaptureCore check');
  } finally {
    await bridge.dispose();
  }
}

async function main(): Promise<void> {
  await testSwiftDeviceImporterRpc();
  console.log(JSON.stringify({ organizeD2SwiftCheck: 'PASS' }));
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
