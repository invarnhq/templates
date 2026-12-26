/**
 * Self-test of scripts/check-workflow-templates.mjs. Run: node --test scripts/test/
 *
 * Each file in workflow-templates/ starts with two comment lines:
 *   # folder: <platform>/<slug>    the folders the file is checked as sitting in
 *   # expect: ok | <REASON>        what the checker must answer
 * and may add a third:
 *   # release page step: accepted   read as if the release page step were accepted, to test the rules on that step
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkWorkflowTemplate, checkRepository } from '../check-workflow-templates.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const cases = path.join(here, 'workflow-templates')
const repoRoot = path.resolve(here, '..', '..')

for (const name of fs.readdirSync(cases).filter((n) => n.endsWith('.yaml')).sort()) {
  const text = fs.readFileSync(path.join(cases, name), 'utf8')
  const folder = text.match(/^# folder: ([^/\s]+)\/(\S+)$/m)
  const expect = text.match(/^# expect: (\S+)$/m)
  const releasePageStepAccepted = /^# release page step: accepted$/m.test(text)
  test(`${name} → ${expect?.[1]}`, () => {
    assert.ok(folder && expect, `${name} must start with # folder: and # expect: lines`)
    const result = checkWorkflowTemplate(text, { platform: folder[1], slug: folder[2], releasePageStepAccepted })
    if (expect[1] === 'ok') assert.equal(result.ok, true, result.ok ? '' : `${result.reason}: ${result.detail}`)
    else assert.equal(result.ok ? 'ok' : result.reason, expect[1], result.ok ? '' : result.detail)
  })
}

test('every refusal Invarn names, that this checker mirrors, has a failing case', () => {
  const covered = new Set(
    fs
      .readdirSync(cases)
      .map((n) => fs.readFileSync(path.join(cases, n), 'utf8').match(/^# expect: (\S+)$/m)?.[1])
      .filter(Boolean),
  )
  for (const reason of [
    'PARSE_ERROR',
    'BAD_API_VERSION',
    'UNKNOWN_PLATFORM',
    'PLATFORM_MISMATCH',
    'MISSING_PURPOSE',
    'UNKNOWN_PURPOSE',
    'BAD_JAVA_RANGE',
    'TEAM_WORKFLOW_NAME',
    'RELEASE_PAGE_STEP',
    'SCRIPT_STEP',
    'ANY_LANE_STEP',
    'APP_STORE_OPTIONS',
    'GENERATED_NOTES',
    'FREE_ARGUMENTS_INPUT',
    'FREE_TASK_OR_SCHEME',
    'BRACED_REFERENCE',
    'NOT_FILLED_BY_SCANNER',
    'UNKNOWN_SIGNING',
    'SIGNING_NOT_ON_A_BUILD_STEP',
    'SKIPPED_APP_BUILD',
    'STORE_UPLOAD_SKIPPED',
    'PLAY_VERSION_WITHOUT_UPLOAD',
    'APP_STORE_UPLOAD_WITHOUT_SIGNING',
    'UNKNOWN_FIELD',
    'BAD_VERSION',
  ]) {
    assert.ok(covered.has(reason), `no case expects ${reason}`)
  }
})

/** A throwaway repository holding the given files, removed after `fn`. */
function withRepo(files, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-templates-'))
  try {
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
      fs.writeFileSync(path.join(root, rel), text)
    }
    return fn(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

const sample = fs.readFileSync(path.join(cases, 'ok-android-pull-requests.yaml'), 'utf8')
const at = (version) => sample.replace('version: 1.0.0', `version: ${version}`)
const reasons = (result) => result.problems.map((p) => `${p.file}: ${p.reason}`)

test('a template with its byte-identical snapshot passes', () => {
  withRepo(
    {
      'workflows/android/sample-check/template.yaml': sample,
      'workflows/android/sample-check/versions/1.0.0.yaml': sample,
    },
    (root) => {
      const result = checkRepository(root)
      assert.deepEqual(reasons(result), [])
      assert.equal(result.checked.length, 2)
    },
  )
})

test('a template whose version has no snapshot is refused (SNAPSHOT_MISSING)', () => {
  withRepo({ 'workflows/android/sample-check/template.yaml': sample }, (root) => {
    assert.deepEqual(reasons(checkRepository(root)), ['workflows/android/sample-check/template.yaml: SNAPSHOT_MISSING'])
  })
})

test('a snapshot that differs from template.yaml is refused (SNAPSHOT_DIFFERS)', () => {
  withRepo(
    {
      'workflows/android/sample-check/template.yaml': sample,
      'workflows/android/sample-check/versions/1.0.0.yaml': sample.replace('Sample check', 'Sample checks'),
    },
    (root) => {
      assert.deepEqual(reasons(checkRepository(root)), ['workflows/android/sample-check/template.yaml: SNAPSHOT_DIFFERS'])
    },
  )
})

test('a snapshot named for another version is refused (BAD_VERSION)', () => {
  withRepo(
    {
      'workflows/android/sample-check/template.yaml': sample,
      'workflows/android/sample-check/versions/1.0.0.yaml': sample,
      'workflows/android/sample-check/versions/1.0.1.yaml': sample,
    },
    (root) => {
      assert.deepEqual(reasons(checkRepository(root)), ['workflows/android/sample-check/versions/1.0.1.yaml: BAD_VERSION'])
    },
  )
})

test('a later version may change titles and inputs, but not the fixed steps (STEPS_CHANGED)', () => {
  const retitled = at('1.1.0').replace('title: Build the debug app', 'title: Build the app')
  withRepo(
    {
      'workflows/android/sample-check/template.yaml': retitled,
      'workflows/android/sample-check/versions/1.0.0.yaml': sample,
      'workflows/android/sample-check/versions/1.1.0.yaml': retitled,
    },
    (root) => assert.deepEqual(reasons(checkRepository(root)), []),
  )
  const reordered = at('2.0.0').replace(
    '  - kind: android-unit-test\n    needs:\n      variables: [MODULE]\n  - kind: slack\n    skipped_until_set: [SLACK_WEBHOOK_URL]\n',
    '  - kind: slack\n    skipped_until_set: [SLACK_WEBHOOK_URL]\n  - kind: android-unit-test\n',
  )
  assert.notEqual(reordered, at('2.0.0'))
  withRepo(
    {
      'workflows/android/sample-check/template.yaml': reordered,
      'workflows/android/sample-check/versions/1.0.0.yaml': sample,
      'workflows/android/sample-check/versions/2.0.0.yaml': reordered,
    },
    (root) =>
      assert.deepEqual(reasons(checkRepository(root)), [
        'workflows/android/sample-check/versions/2.0.0.yaml: STEPS_CHANGED',
        'workflows/android/sample-check/template.yaml: STEPS_CHANGED',
      ]),
  )
  const unmarked = at('1.2.0').replace('    skipped_until_set: [SLACK_WEBHOOK_URL]\n', '')
  withRepo(
    {
      'workflows/android/sample-check/template.yaml': unmarked,
      'workflows/android/sample-check/versions/1.0.0.yaml': sample,
      'workflows/android/sample-check/versions/1.2.0.yaml': unmarked,
    },
    (root) => assert.equal(checkRepository(root).problems.filter((p) => p.reason === 'STEPS_CHANGED').length, 2),
  )
})

test('a workflow template under templates/ is refused (WORKFLOW_OUTSIDE_PLATFORM_FOLDER)', () => {
  withRepo(
    {
      'templates/sample-check/template.yaml': sample,
      'templates/sample-check/versions/1.0.0.yaml': sample,
    },
    (root) =>
      assert.deepEqual(reasons(checkRepository(root)), [
        'templates/sample-check/template.yaml: WORKFLOW_OUTSIDE_PLATFORM_FOLDER',
        'templates/sample-check/versions/1.0.0.yaml: WORKFLOW_OUTSIDE_PLATFORM_FOLDER',
      ]),
  )
})

test('a platform folder that is not a platform is refused (UNKNOWN_PLATFORM)', () => {
  withRepo({ 'workflows/desktop/sample-check/template.yaml': sample }, (root) =>
    assert.deepEqual(reasons(checkRepository(root)), ['workflows/desktop: UNKNOWN_PLATFORM']),
  )
})

test('stray files in a template folder are refused (STRAY_FILE)', () => {
  withRepo(
    {
      'workflows/android/sample-check/template.yaml': sample,
      'workflows/android/sample-check/versions/1.0.0.yaml': sample,
      'workflows/android/sample-check/notes.txt': 'x',
      'workflows/android/sample-check/versions/latest.yaml': sample,
    },
    (root) =>
      assert.deepEqual(reasons(checkRepository(root)).sort(), [
        'workflows/android/sample-check/notes.txt: STRAY_FILE',
        'workflows/android/sample-check/versions/latest.yaml: STRAY_FILE',
      ]),
  )
})

test('this repository passes, and no protocol template is read as a workflow template', () => {
  const result = checkRepository(repoRoot)
  assert.deepEqual(reasons(result), [])
  assert.ok(result.checked.every((f) => path.relative(repoRoot, f).startsWith('workflows' + path.sep)))
})
