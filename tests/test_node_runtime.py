"""Node.js runtime policy for the ChatGPT bridge (chatgpt_bridge.resolve_node) and its pinning files.

Every Node.js here is a synthetic shell script in a private temporary folder: no real Node.js, SDK,
ChatGPT account or Keychain is used, and no test depends on which Node.js the machine has installed."""
import json, os, re, stat, subprocess, sys, tempfile, textwrap, unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import server, chatgpt_bridge  # noqa: E402
from chatgpt_bridge import BridgeError, resolve_node, node_supported  # noqa: E402

MIN = '.'.join(map(str, chatgpt_bridge.NODE_MIN))


class FakeNodes:
    """Writes fake `node` executables. Each answers `-p ...` with its version and its own path (execPath),
    logs every invocation, and, when started with a script argument, writes a protocol line and exits."""
    def __init__(self, test):
        t = tempfile.TemporaryDirectory(); test.addCleanup(t.cleanup)
        self.root = Path(os.path.realpath(t.name)); self.log = self.root / 'calls.log'

    def make(self, folder, version='24.24.0', exec_path=None, exit_code=0, body=None):
        d = self.root / folder; d.mkdir(parents=True, exist_ok=True)
        exe = d / 'node'
        exe.write_text(body or textwrap.dedent(f'''\
            #!/bin/sh
            printf '%s\\n' "$0 $*" >> "{self.log}"
            if [ "$1" = "-p" ]; then printf '%s\\n%s\\n' "{version}" "{exec_path or exe}"; exit {exit_code}; fi
            read -r _request
            echo '{{"id":0,"ok":false,"error":{{"code":"fake_started","message":"fake {version}","retryable":false}}}}'
            '''))
        exe.chmod(exe.stat().st_mode | stat.S_IXUSR)
        return str(exe)

    def calls(self):
        return self.log.read_text().splitlines() if self.log.exists() else []


def code_of(fn, *a, **k):
    try: fn(*a, **k)
    except BridgeError as e: return e.code
    return None


class VersionPolicy(unittest.TestCase):
    def test_supported_range(self):
        self.assertTrue(node_supported(MIN))
        self.assertTrue(node_supported(f'{chatgpt_bridge.NODE_MAJOR}.99.0'))
        for v in ['24.22.3', '24.23.9', '22.24.0', '26.15.1', '25.0.0', '', None, '24.24', 'v24.24.0', '24.24.0-rc.1', ' 24.24.0', '24.24.0\n']:
            self.assertFalse(node_supported(v), v)


class ResolveNode(unittest.TestCase):
    def setUp(self):
        self.f = FakeNodes(self)

    def env(self, path_dirs=(), **extra):
        return {'PATH': os.pathsep.join(str(self.f.root / d) for d in path_dirs) or str(self.f.root / 'empty'), 'HOME': str(self.f.root), **extra}

    def test_supported_version_on_path(self):
        exe = self.f.make('a', MIN)
        self.assertEqual(resolve_node(self.env(['a'])), (exe, MIN))

    def test_below_floor_unsupported_major_and_newer_major_refused(self):
        for i, v in enumerate(['24.22.3', '22.24.0', '26.15.1']):
            self.f.make(f'v{i}', v)
            with self.assertRaises(BridgeError) as e: resolve_node(self.env([f'v{i}']))
            self.assertEqual(e.exception.code, 'node_unsupported', v)
            self.assertIn(v, e.exception.message); self.assertNotIn(str(self.f.root), e.exception.message)

    def test_missing_node(self):
        self.assertEqual(code_of(resolve_node, self.env()), 'node_missing')
        self.assertEqual(code_of(resolve_node, {'HOME': str(self.f.root)}), 'node_missing')

    def test_invalid_explicit_path_is_not_replaced(self):
        self.f.make('good', MIN)
        for bad in ['relative/node', str(self.f.root / 'nope' / 'node'), str(self.f.root)]:
            self.assertEqual(code_of(resolve_node, self.env(['good'], CURIVEN_NODE=bad)), 'node_invalid', bad)
        noexec = self.f.root / 'noexec'; noexec.write_text('#!/bin/sh\n'); noexec.chmod(0o600)
        self.assertEqual(code_of(resolve_node, self.env(['good'], CURIVEN_NODE=str(noexec))), 'node_invalid')
        self.assertEqual(self.f.calls(), [], 'the good Node.js on PATH was never consulted')

    def test_explicit_path_takes_priority_over_path(self):
        explicit = self.f.make('explicit', MIN)
        self.f.make('onpath', '24.99.0')
        self.assertEqual(resolve_node(self.env(['onpath'], CURIVEN_NODE=explicit)), (explicit, MIN))
        self.f.make('old', '24.22.3')
        self.assertEqual(code_of(resolve_node, self.env(['onpath'], CURIVEN_NODE=str(self.f.root / 'old' / 'node'))), 'node_unsupported',
                         'an unsupported explicit Node.js is refused, not swapped for the supported one on PATH')

    def test_first_on_path_only(self):
        self.f.make('first', '26.15.1'); self.f.make('second', MIN)
        self.assertEqual(code_of(resolve_node, self.env(['first', 'second'])), 'node_unsupported')
        self.assertEqual(resolve_node(self.env(['second', 'first']))[1], MIN)

    def test_path_differences_select_different_nodes(self):
        self.f.make('mise', MIN); self.f.make('brew', '26.15.1')
        self.assertEqual(resolve_node(self.env(['mise', 'brew']))[1], MIN)            # interactive shell with mise first
        self.assertEqual(code_of(resolve_node, self.env(['brew', 'mise'])), 'node_unsupported')  # login shell with Homebrew first
        self.assertEqual(code_of(resolve_node, self.env(['usr-bin-only'])), 'node_missing')     # launchd-like PATH

    def test_version_check_failures(self):
        bodies = {
            'exit1': None,
            'garbage': '#!/bin/sh\necho "not a version"\n',
            'one_line': '#!/bin/sh\necho 24.24.0\n',
            'relative_exec': None,
            'missing_exec': None,
            'hangs': '#!/bin/sh\nexec sleep 30\n',
        }
        self.f.make('exit1', MIN, exit_code=1)
        self.f.make('relative_exec', MIN, exec_path='node')
        self.f.make('missing_exec', MIN, exec_path=str(self.f.root / 'gone' / 'node'))
        for name in ['garbage', 'one_line', 'hangs']: self.f.make(name, body=bodies[name])
        with mock.patch.object(chatgpt_bridge, 'NODE_PROBE_TIMEOUT', 0.5):
            for name in bodies:
                self.assertEqual(code_of(resolve_node, self.env([name])), 'node_check_failed', name)

    def test_launcher_resolves_to_the_binary_that_is_checked_and_run(self):
        real = self.f.make('real', MIN)
        shim = self.f.make('shim', MIN, exec_path=real)   # e.g. a version-manager shim that execs the real binary
        exe, v = resolve_node(self.env(['shim']))
        self.assertEqual((exe, v), (real, MIN))
        self.assertTrue(any(c.startswith(real + ' -p') for c in self.f.calls()), 'the executed binary was itself probed')

    def test_launcher_pointing_at_a_different_version_is_refused(self):
        other = self.f.make('other', '24.22.3')
        self.f.make('liar', MIN, exec_path=other)   # claims a supported version but names an old binary as execPath
        self.assertEqual(code_of(resolve_node, self.env(['liar'])), 'node_check_failed')

    def test_probe_gets_no_node_options(self):
        exe = self.f.make('a', MIN, body=textwrap.dedent(f'''\
            #!/bin/sh
            env > "{self.f.root}/probe-env.txt"
            printf '%s\\n%s\\n' "{MIN}" "$0"
            '''))
        resolve_node(self.env(['a'], NODE_OPTIONS='--require /x.js', OPENAI_API_KEY='sk-x', CURIVEN_NODE=exe))
        seen = (self.f.root / 'probe-env.txt').read_text()
        for k in ['NODE_OPTIONS', 'OPENAI_API_KEY', 'CURIVEN_NODE']: self.assertNotIn(k + '=', seen)


class BridgeStartsTheCheckedNode(unittest.TestCase):
    """Bridge._command → Popen: the executed argv[0] is the checked binary, and the child is told which version was checked."""
    def setUp(self):
        self.f = FakeNodes(self)
        t = tempfile.TemporaryDirectory(); self.addCleanup(t.cleanup)
        env = mock.patch.dict(os.environ, {'CURIVEN_CHATGPT_DIR': os.path.join(t.name, 'chatgpt'), 'CURIVEN_SIWC_DIR': os.path.join(t.name, 'sdk')})
        env.start(); self.addCleanup(env.stop)
        # Pretend an SDK is installed so _command reaches the Node.js policy. Test mode would (rightly) refuse to start a
        # bridge against an installed SDK, so it is switched off for _command only; every executable here is a fake script.
        sdk = mock.patch.object(chatgpt_bridge, 'sdk_installed', return_value=True); sdk.start(); self.addCleanup(sdk.stop)
        tm = mock.patch.object(chatgpt_bridge.test_guard, 'test_mode', return_value=False); tm.start(); self.addCleanup(tm.stop)

    def start(self, **env):
        b = chatgpt_bridge.Bridge(); self.addCleanup(b.close)
        with mock.patch.dict(os.environ, env):
            with self.assertRaises(BridgeError) as e: b.call('session', timeout=5)
        return e.exception

    def test_checked_binary_is_executed(self):
        real = self.f.make('real', MIN)
        shim = self.f.make('shim', MIN, exec_path=real)
        e = self.start(PATH=str(self.f.root / 'shim'))
        self.assertEqual(e.code, 'fake_started', 'the child reported its start-up line through the bridge')
        runs = [c for c in self.f.calls() if ' -p ' not in c]
        self.assertEqual(len(runs), 1); self.assertTrue(runs[0].startswith(real + ' ' + str(ROOT / 'chatgpt' / 'bridge.mjs')), runs)
        self.assertFalse(any(c.startswith(shim + ' ' + str(ROOT)) for c in self.f.calls()))

    def test_child_receives_checked_version(self):
        exe = self.f.make('a', body=textwrap.dedent(f'''\
            #!/bin/sh
            if [ "$1" = "-p" ]; then printf '%s\\n%s\\n' "{MIN}" "$0"; exit 0; fi
            read -r _request
            printf '{{"id":0,"ok":false,"error":{{"code":"saw","message":"%s","retryable":false}}}}\\n' "$CURIVEN_NODE_EXPECT"
            '''))
        e = self.start(CURIVEN_NODE=exe)
        self.assertEqual((e.code, e.message), ('saw', MIN))

    def test_unsupported_node_never_starts_the_bridge(self):
        self.f.make('old', '24.22.3')
        self.assertEqual(self.start(PATH=str(self.f.root / 'old')).code, 'node_unsupported')
        self.assertEqual([c for c in self.f.calls() if ' -p ' not in c], [])

    def test_test_mode_still_blocks_an_installed_sdk(self):
        with mock.patch.object(chatgpt_bridge.test_guard, 'test_mode', return_value=True):
            self.assertEqual(self.start(PATH=str(self.f.root / 'none')).code, 'test_mode_blocked')

    def test_sdk_missing_is_reported_before_node(self):
        with mock.patch.object(chatgpt_bridge, 'sdk_installed', return_value=False):
            self.assertEqual(self.start(PATH=str(self.f.root / 'none')).code, 'sdk_missing')


class BridgeSelfCheck(unittest.TestCase):
    """chatgpt/bridge.mjs refuses to run when its own version differs from the one chatgpt_bridge.py checked.
    Uses the Node.js running this suite; skipped only if none is on PATH."""
    def run_bridge(self, expect):
        import shutil
        node = shutil.which('node')
        if not node: self.skipTest('no Node.js on PATH')
        env = {'PATH': os.environ.get('PATH', ''), 'CURIVEN_NODE_EXPECT': expect, 'CURIVEN_TEST': '1'}
        return subprocess.run([node, str(ROOT / 'chatgpt' / 'bridge.mjs')], input='', capture_output=True, text=True, timeout=20, env=env)

    def test_mismatch_refused(self):
        r = self.run_bridge('0.0.1')
        self.assertEqual(r.returncode, 2)
        self.assertEqual(json.loads(r.stdout.splitlines()[0])['error']['code'], 'node_mismatch')

    def test_match_passes_the_check(self):
        node_v = subprocess.run(['node', '-p', 'process.versions.node'], capture_output=True, text=True).stdout.strip()
        r = self.run_bridge(node_v)
        self.assertNotIn('node_mismatch', r.stdout)
        self.assertEqual(json.loads(r.stdout.splitlines()[0])['error']['code'], 'bridge_config', 'the next start-up check ran')


class RefusingBridge:
    def __init__(self, code): self.code = code
    def call(self, op, timeout=30, **args): raise BridgeError(self.code, f'Node.js 24.22.3에서는 ChatGPT 연결을 시작하지 않아요. {chatgpt_bridge.node_policy_text()}가 필요해요.')


class ServerMapping(unittest.TestCase):
    def test_provider_status_reports_refusal_and_stays_offline(self):
        for code in server.NODE_CODES:
            st = server.ChatGPTProvider(bridge=RefusingBridge(code)).status()
            self.assertEqual((st['status'], st['online'], st['error']['code']), ('error', False, code))
            self.assertIn(chatgpt_bridge.node_policy_text(), st['error']['message'])
            with self.assertRaises(BridgeError) as e: server.ChatGPTProvider(bridge=RefusingBridge(code)).respond('s', 'u')
            self.assertEqual(e.exception.code, code)

    def test_node_errors_are_503_with_the_policy_message(self):
        for code in server.NODE_CODES:
            status, body = server.chatgpt_error(BridgeError(code, 'Node.js 24.22.3에서는 … 필요해요.'))
            self.assertEqual(status, 503, code); self.assertFalse(body['ok']); self.assertEqual(body['code'], code)
            self.assertEqual(body['error'], 'Node.js 24.22.3에서는 … 필요해요.')


class PinnedVersionAgreement(unittest.TestCase):
    """The pin, CI, README and setup script must agree with the policy in chatgpt_bridge.py."""
    def test_tool_versions_pin_satisfies_policy(self):
        lines = (ROOT / '.tool-versions').read_text().splitlines()
        node = [l for l in lines if l.split()[:1] == ['nodejs']]
        self.assertEqual(len(node), 1); self.assertRegex(node[0], r'^nodejs \d+\.\d+\.\d+$', 'exact version, no trailing space (setup-node parses it with a line regex)')
        pin = node[0].split()[1]
        self.assertTrue(node_supported(pin)); self.assertEqual(pin, MIN, 'the pin is the security floor; raise both together')

    def test_ci_reads_the_pin(self):
        ci = (ROOT / '.github' / 'workflows' / 'ci.yml').read_text()
        self.assertIn("node-version-file: '.tool-versions'", ci)
        self.assertNotRegex(ci, r"node-version:\s")

    def test_readme_and_setup_script_state_the_policy(self):
        readme = (ROOT / 'README.md').read_text()
        self.assertIn(f'Node.js {chatgpt_bridge.NODE_MAJOR} at {MIN} or newer', readme)
        self.assertNotRegex(readme, r'Node 22\.12')
        setup = (ROOT / 'tools' / 'setup-chatgpt-sdk.sh').read_text()
        self.assertIn('chatgpt_bridge.py" --check-node', setup)
        self.assertNotRegex(setup, r'22\.12|process\.versions\.node')


if __name__ == '__main__':
    unittest.main()
