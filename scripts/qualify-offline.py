"""Bounded builder/replay checks on copies only; never touches the source tree.

Usage: python qualify-offline.py SOURCE_PROJECT CANDIDATE.html [FRESH_QA_DIR]
Writes fixture copies only under this verifier's offline directory.
"""
import copy
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys

source = Path(sys.argv[1]).resolve()
candidate = Path(sys.argv[2]).resolve()
root = Path(__file__).resolve().parent
assert len(sys.argv) == 4, 'Usage: python qualify-offline.py SOURCE_PROJECT CANDIDATE.html FRESH_QA_DIR'
fixture_root = Path(sys.argv[3]).resolve()
assert source != fixture_root and source not in fixture_root.parents, 'QA directory must be outside source tree.'
assert not fixture_root.exists(), 'Choose a fresh QA directory.'
fixture_root.mkdir(parents=True)
manifest = json.loads(Path(str(candidate) + '.manifest.json').read_text())
builder = root / 'build-offline.mjs'
node = shutil.which('node')
assert node
allowlist = [entry['path'] for entry in manifest['sourceFiles']]
for entry in manifest['sourceFiles']:
    data = (source / entry['path']).read_bytes()
    assert hashlib.sha256(data).hexdigest() == entry['sha256']

def invoke(project, output):
    return subprocess.run([node, '--expose-internals', str(builder), str(project), str(output)], capture_output=True, text=True)

def new_fixture(name):
    case = fixture_root / name
    assert not case.exists(), 'Remove or use a fresh QA folder before rerunning.'
    project = case / 'project'
    (project / 'dist').mkdir(parents=True)
    for name in allowlist:
        shutil.copyfile(source / name, project / name)
    return case, project

results = []
case, project = new_fixture('reproducible-build')
rebuilt = case / 'rebuilt.html'
run = invoke(project, rebuilt)
assert run.returncode == 0, run.stderr
assert rebuilt.read_bytes() == candidate.read_bytes()
results.append({'case': 'same source rebuild', 'expected': 'identical final HTML bytes', 'observed': 'identical', 'exitCode': run.returncode, 'pass': True})

cases = [
    ('unknown-import', 'dist/app.mjs', lambda text: "import {unexpected} from './unknown.mjs';\n" + text, 'Unknown import provider'),
    ('unresolved-export', 'dist/app.mjs', lambda text: text.replace('PRESET_SCENARIOS,', 'MissingExportFromEngine,PRESET_SCENARIOS,', 1), 'Unresolved import'),
    ('dynamic-import', 'dist/engine.mjs', lambda text: text + "\nconst unsupported = import('./engine.mjs');\n", 'Dynamic import unsupported'),
    ('mutable-export', 'dist/engine.mjs', lambda text: text + '\nexport let unsupportedBinding = 1;\n', 'Mutable exports require live bindings'),
    ('wrong-script-entry', 'dist/index.html', lambda text: text.replace('src="app.mjs"', 'src="lab-ui.mjs"'), 'app.mjs'),
    ('duplicate-id', 'dist/lab.html', lambda text: text.replace('</body>', '<div id="workbench"></div></body>'), 'Duplicate static DOM IDs'),
    ('external-css', 'dist/lab.css', lambda text: text + '\n.lab-page{background-image:url(https://invalid.example/not-loaded.png)}\n', 'CSS external resource unsupported'),
    ('external-image', 'dist/lab.html', lambda text: text.replace('</body>', '<img src="https://invalid.example/not-loaded.png"></body>'), 'Automatic external resource remains in body'),
]
for name, relative, mutate, marker in cases:
    case, project = new_fixture(name)
    path = project / relative
    before = path.read_text()
    after = mutate(before)
    assert before != after
    path.write_text(after)
    output = case / 'rejected.html'
    run = invoke(project, output)
    assert run.returncode != 0
    assert marker in run.stderr, run.stderr
    assert not output.exists() and not Path(str(output) + '.manifest.json').exists()
    results.append({'case': name, 'expected': marker, 'exitCode': run.returncode, 'observed': marker, 'outputCreated': False, 'pass': True})

case, project = new_fixture('output-in-source')
output = project / 'forbidden.html'
run = invoke(project, output)
assert run.returncode != 0 and 'Refusing output inside source tree' in run.stderr
assert not output.exists()
results.append({'case': 'output-in-source', 'expected': 'refuse before source write', 'observed': 'Refusing output inside source tree', 'exitCode': run.returncode, 'outputCreated': False, 'pass': True})

# Sensor qualification: bind manifest to mutated final bytes, leaving original
# source hashes valid, so the AST checker must detect changed actual logic.
sensor_case = fixture_root / 'ast-sensor-mutation'
sensor_case.mkdir()
mutant = sensor_case / 'mutated.html'
before = candidate.read_text()
needle = "id: 'weekday-warmup'"
assert before.count(needle) == 1
after = before.replace(needle, "id: 'weekday-warmup-mutant'", 1)
mutant.write_text(after)
mutant_manifest = copy.deepcopy(manifest)
mutant_manifest['output'] = str(mutant)
mutant_manifest['outputSha256'] = hashlib.sha256(after.encode()).hexdigest()
mutant_manifest['outputBytes'] = len(after.encode())
Path(str(mutant) + '.manifest.json').write_text(json.dumps(mutant_manifest))
run = subprocess.run([node, '--expose-internals', str(root / 'verify-offline.mjs'), str(source), str(mutant)], capture_output=True, text=True)
assert run.returncode != 0 and 'differs from source AST' in run.stderr, run.stderr
results.append({'case': 'AST sensor changed embedded engine', 'expected': 'detect source AST mismatch despite accurate mutant output hash', 'observed': 'differs from source AST', 'exitCode': run.returncode, 'pass': True})

receipt = {'status': 'PASS', 'candidateSha256': hashlib.sha256(candidate.read_bytes()).hexdigest(),
    'builderSha256': hashlib.sha256(builder.read_bytes()).hexdigest(),
    'qualificationScriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
    'astVerifierSha256': hashlib.sha256((root / 'verify-offline.mjs').read_bytes()).hexdigest(),
    'fixtureDirectory': str(fixture_root), 'cases': results,
    'sourceTreeChanged': False, 'fileOriginVerification': 'NOT_VERIFIED'}
for entry in manifest['sourceFiles']:
    assert hashlib.sha256((source / entry['path']).read_bytes()).hexdigest() == entry['sha256']
print(json.dumps(receipt, ensure_ascii=False, indent=2))
