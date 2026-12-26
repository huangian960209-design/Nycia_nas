import assert from 'node:assert/strict'
import { access, mkdtemp, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { FileLogger, SpawnCommandRunner } from '../src/main/command-runner.js'
import { ProcessSupervisor } from '../src/main/process-supervisor.js'

test('tracks and terminates a hidden process tree', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'nassav-supervisor-'))
  const logger = new FileLogger(path.join(root, 'logs'))
  const pidFile = path.join(root, 'config', 'stack-pids.json')
  // The desktop ships on Windows. On POSIX verify the Windows command, then
  // signal only the fixture recorded by this supervisor.
  const runner =
    process.platform === 'win32'
      ? new SpawnCommandRunner(logger)
      : {
          async run(command: string, args: string[]) {
            const [{ pid }] = JSON.parse(await readFile(pidFile, 'utf8'))
            assert.equal(command, 'taskkill.exe')
            assert.deepEqual(args, ['/PID', String(pid), '/T', '/F'])
            process.kill(pid)
            return { exitCode: 0, stdout: '', stderr: '' }
          },
        }
  const supervisor = new ProcessSupervisor(pidFile, path.join(root, 'logs'), runner, logger)
  context.after(async () => supervisor.stopAll(['fixture']))

  await supervisor.start({
    name: 'fixture',
    command: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 30000)'],
    cwd: root,
    env: {},
    restartLimit: 0,
  })
  assert.equal(supervisor.isRunning('fixture'), true)
  await access(pidFile)

  await supervisor.stopAll(['fixture'])
  assert.equal(supervisor.isRunning('fixture'), false)
  await assert.rejects(access(pidFile))
})
