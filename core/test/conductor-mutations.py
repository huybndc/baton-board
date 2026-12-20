"""Targeted acceptance mutations. Run from core: python3 test/conductor-mutations.py."""
from pathlib import Path
import shutil
import subprocess
import tempfile

core = Path(__file__).resolve().parents[1]
mutations = {
    'freshness-only': ('st.mtimeMs >= item.createdAt_ms || reviewed || committedEvidence(item, full)', 'st.mtimeMs >= item.createdAt_ms'),
    'reject-external': ('st.isFile() && st.size > 0 && Boolean', 'full.startsWith(realpathSync(item.cwd) + path.sep) && st.isFile() && st.size > 0 && Boolean'),
    'allow-empty': ('st.size > 0', 'st.size >= 0'),
    'ignore-provenance': ('st.mtimeMs >= item.createdAt_ms || reviewed || committedEvidence(item, full)', 'true'),
    'ignore-review-reference': ('referencesFile(c.evidence, file)', 'true'),
    'ignore-commit-touched': ('if (!touched.includes(relative)) return false;', ''),
    'ignore-review-pass': ('verdict.pass && verdict.notVerified', 'true && verdict.notVerified'),
    'ignore-review-completeness': ('parseVerdict(JSON.stringify(item.verdict), item.accept.doneWhen)', 'item.verdict'),
    'ignore-commit-bytes': ('git("show", `${sha}:${relative}`).equals(contents)', 'Boolean(git("show", `${sha}:${relative}`))'),
    'reject-closed-review': ('item.note = deps.screen(item.sessionId) === null && item.verdict', 'item.status = deps.screen(item.sessionId) === null ? "needs_huy" : "passed"; item.note = deps.screen(item.sessionId) === null && item.verdict'),
    'follow-no-symlink': ('const full = realpathSync(path.resolve(item.cwd, file));', 'const full = path.resolve(item.cwd, file); if (full.endsWith("link.md")) throw new Error("symlink refused");'),
}
with tempfile.TemporaryDirectory(prefix='baton-accept-mutants-') as tmp:
    target = Path(tmp) / 'core'
    shutil.copytree(core, target, ignore=shutil.ignore_patterns('node_modules', '.git'))
    source = target / 'src/conductor.ts'
    original = source.read_text()
    baseline = subprocess.run(['node', '--test', str(target / 'test/conductor.test.ts')], capture_output=True)
    if baseline.returncode:
        raise SystemExit('Baseline failed: ' + baseline.stdout.decode() + baseline.stderr.decode())
    for name, (before, after) in mutations.items():
        assert before in original, name
        source.write_text(original.replace(before, after))
        result = subprocess.run(['node', '--test', str(target / 'test/conductor.test.ts')], capture_output=True)
        assert result.returncode != 0, f'SURVIVED: {name}'
        assert b'AssertionError' in result.stdout + result.stderr, f'Not killed by assertion: {name}'
        print(f'KILLED: {name}')
