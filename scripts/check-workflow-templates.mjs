#!/usr/bin/env node
/**
 * Checks the workflow templates in this repository.
 *
 * A workflow template (`kind: workflow`) is a named, fixed, ordered list of
 * build steps a project can add as one of its workflows. It lives at
 *
 *   workflows/<platform>/<slug>/template.yaml
 *   workflows/<platform>/<slug>/versions/<version>.yaml
 *
 * and is released with the tag `<platform>/<slug>@<version>`. Invarn reads
 * `versions/<version>.yaml` at the tagged commit and refuses a file that breaks
 * any of the rules below, naming the reason. This checker applies the same
 * rules, under the same names, so a template is refused here before it is
 * tagged rather than skipped after.
 *
 * Two of Invarn's rules are NOT checked here, because they need the build
 * tool's full step list and what each step reads and writes, which this
 * repository does not carry:
 *   - UNKNOWN_STEP: every `kind` must be a step the build tool has.
 *   - SKIPPED_STEP_FEEDS_A_STEP: a step that always runs may not read what a
 *     step marked `skipped_until_set` hands on.
 * Check those by reading the template through Invarn before tagging.
 *
 * Checked here but not by Invarn (stricter, so a slip is caught early):
 *   - UNKNOWN_FIELD: a top-level field outside the list below. Invarn ignores
 *     such a field; refusing it keeps an author from expecting it to work.
 *   - BAD_VERSION: `version` must be a version a tag can carry (`1.0.0`,
 *     `1.1.0-rc.1`), and a snapshot's file name must be its version.
 *   - SNAPSHOT_MISSING / SNAPSHOT_DIFFERS: `template.yaml`'s version must have
 *     a byte-identical snapshot in `versions/`, because Invarn reads only the
 *     snapshot, at the tagged commit.
 *
 * One rule is a standing decision rather than a rule of the file's shape:
 *   - RELEASE_PAGE_STEP: the release page step (`github-release`) is not accepted in workflow templates until further
 *     notice. Invarn lifts it on its side when the step is accepted; here the repository's owner removes it by hand.
 *
 * Usage: node scripts/check-workflow-templates.mjs [repository root]
 * Needs js-yaml 4 (`npm install --no-save js-yaml@4`).
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const yaml = require('js-yaml')

/** The platforms a workflow template can target: the name of its platform folder and the first part of its tag. */
export const PLATFORMS = ['ios', 'android', 'kmm', 'react-native', 'flutter', 'expo']

/** What a template is for. One per template. */
export const PURPOSES = ['pull-requests', 'testers', 'store', 'release', 'health']

/** The top-level fields a workflow template may have. All are required but `java`. */
export const TOP_LEVEL_FIELDS = ['apiVersion', 'kind', 'slug', 'version', 'platform', 'purpose', 'name', 'description', 'java', 'steps']

/** The oldest and newest Java major a template's `java` range may name. */
export const OLDEST_JAVA = 8
export const NEWEST_JAVA = 99

/** The fields a step may have. Only `kind` is required. */
export const STEP_FIELDS = ['kind', 'title', 'inputs', 'needs', 'skipped_until_set', 'filled_by_scanner', 'signing']

/** A slug as a tag can carry it. */
export const SLUG = /^[a-z0-9][a-z0-9-]*$/

/** A version as a tag can carry it. */
export const VERSION = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?$/

/** An environment variable name. */
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/

/**
 * The variable names Invarn fills in for each project of a platform when the project is set up. Only these may be
 * listed under a step's `filled_by_scanner`. Keep in step with Invarn: a name Invarn stops filling is refused there.
 */
export const FILLED_BY_SCANNER = {
  ios: ['IOS_PROJECT_PATH', 'IOS_SCHEME', 'IOS_PODS_DIR', 'IOS_SPM_RESOLVED_PATH', 'CONFIGURATION'],
  android: ['PROJECT_LOCATION', 'MODULE', 'BUILD_TYPE', 'JAVA_VERSION', 'GRADLE_OPTS'],
  kmm: [
    'PROJECT_LOCATION',
    'SHARED_MODULE',
    'ANDROID_APP_MODULE',
    'IOS_PROJECT_PATH',
    'IOS_SCHEME',
    'KMM_IOS_INTEGRATION',
    'KMM_XCFRAMEWORK_TASK',
    'KMM_XCFRAMEWORK_GRADLE_ARGS',
    'KMM_XCFRAMEWORK_BUILT',
    'KMM_XCFRAMEWORK_PATH',
    'KMM_PODS_DIR',
    'IOS_SPM_RESOLVED_PATH',
    'KMM_KOTLIN_VERSIONS_FILE',
    'IOS_CONFIGURATION',
    'JAVA_VERSION',
    'GRADLE_OPTS',
  ],
  'react-native': ['NODE_VERSION', 'IOS_WORKSPACE', 'IOS_SCHEME', 'IOS_CONFIGURATION', 'ANDROID_PROJECT_LOCATION'],
  flutter: ['FLUTTER_VERSION'],
  expo: ['NODE_VERSION'],
}

/** The names of a project's own (Team) workflows. A template is never named like one. */
export const TEAM_WORKFLOW_NAMES = ['primary', 'debug', 'install', 'store', 'install-android', 'store-android', 'install-ios', 'store-ios']

/** The general step that runs any command, and the step that runs any lane of the release tool: never in a template. */
const SCRIPT_STEP = 'script'
const ANY_LANE_STEP = 'fastlane'

/** The App Store upload step, and its free input of extra flags, which a template never sets. */
const APP_STORE_UPLOAD = 'app-store-deploy'
const APP_STORE_OPTIONS = 'options'
/** The Google Play upload step. */
const GOOGLE_PLAY_UPLOAD = 'google-play-deploy'
const STORE_UPLOADS = [APP_STORE_UPLOAD, GOOGLE_PLAY_UPLOAD]

/**
 * The release page step, and its input that has release notes generated from commits, which a template never sets.
 * The step itself is not accepted in workflow templates until further notice (RELEASE_PAGE_STEP).
 */
const RELEASE_PAGE_STEP = 'github-release'
const GENERATED_NOTES_INPUT = 'generate_notes'

/** Inputs that pass any flags straight to the tool underneath. A template never sets one, to anything. */
export const FREE_ARGUMENT_INPUTS = [
  'gradle_options',
  'arguments',
  'carthage_options',
  'additional_build_params',
  'ios_additional_params',
  'android_additional_params',
  'additional_params',
  'xcodebuild_options',
]

/** Inputs that say what a step runs: written in the template, or a variable the step marks `filled_by_scanner`. */
export const TASK_INPUTS = ['gradle_task', 'scheme']

/** The steps that build the app: never marked `skipped_until_set`. */
export const APP_BUILD_STEPS = [
  'gradle-build',
  'android-build',
  'android-build-for-ui-testing',
  'flutter-build',
  'xcode-archive',
  'ios-archive',
  'xcode-build-for-simulator',
  'xcode-build-for-test',
  'xcodebuild',
]

/** The only value `signing` may take, and the build steps that may carry it. */
export const SIGNINGS = ['release']
export const SIGNING_BUILD_STEPS = ['gradle-build', 'android-build']

/** Names whose mention in a step's title or inputs makes the template one that signs an iPhone build. */
const IOS_SIGNING_NAMES =
  /\b(IOS_SIGNING_(?:CERTIFICATE_BASE64|CERTIFICATE_PASSWORD|PROFILES_BASE64|PROFILE_LINES|TEAM_ID|EXPORT_KIND|METHOD)|APPLE_API_KEY_ID|APPLE_API_ISSUER_ID|APPLE_API_KEY_PATH)\b/

const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const isText = (v) => typeof v === 'string' && v.trim().length > 0

/**
 * Read the optional `java` field: the Java majors the template runs on, written beside `steps` as
 *
 *     java:
 *       max: 22        # the newest Java the template runs on
 *       min: 17        # optional: the oldest
 *
 * Absent (or empty) is no range. Otherwise a map with only `min` and/or `max`, at least one of them, each a whole
 * number from OLDEST_JAVA to NEWEST_JAVA, `min` not above `max`. Answers null when the field is fine, else what is wrong.
 */
function javaRangeProblem(value) {
  if (value === undefined || value === null) return null
  if (!isMap(value)) return `java is ${JSON.stringify(value)}; write a map with min and/or max (for example java: { max: 22 })`
  const extra = Object.keys(value).filter((k) => k !== 'min' && k !== 'max')
  if (extra.length > 0) return `java has field(s) it may not have: ${extra.join(', ')} (only min and max)`
  const bound = (key) => {
    const v = value[key]
    if (v === undefined || v === null) return null
    if (typeof v !== 'number' || !Number.isInteger(v) || v < OLDEST_JAVA || v > NEWEST_JAVA) {
      return `java.${key} is ${JSON.stringify(v)}; it must be a whole Java major from ${OLDEST_JAVA} to ${NEWEST_JAVA}`
    }
    return v
  }
  const min = bound('min')
  const max = bound('max')
  if (typeof min === 'string') return min
  if (typeof max === 'string') return max
  if (min === null && max === null) return 'java states neither min nor max'
  if (min !== null && max !== null && min > max) return `java.min (${min}) is above java.max (${max})`
  return null
}

/** A list of env names; absent = empty; null when malformed. */
function envNames(value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) return null
  if (!value.every((v) => typeof v === 'string' && ENV_NAME.test(v))) return null
  return [...value]
}

/** Every string in a value, at any depth. */
function strings(value) {
  const out = []
  const walk = (v) => {
    if (typeof v === 'string') out.push(v)
    else if (Array.isArray(v)) v.forEach(walk)
    else if (v && typeof v === 'object') Object.values(v).forEach(walk)
  }
  walk(value)
  return out
}

/**
 * Check one workflow template file. `platform` and `slug` are its folders (`workflows/<platform>/<slug>/`).
 * `releasePageStepAccepted` reads the file as if the release page step were accepted (this checker's own tests use it
 * to check the rules on that step; the repository's check never passes it).
 * Answers `{ ok: true, template }` or `{ ok: false, reason, detail }` with the first rule it breaks.
 */
export function checkWorkflowTemplate(text, { platform, slug, releasePageStepAccepted = false }) {
  const refuse = (reason, detail) => ({ ok: false, reason, detail })

  let body
  try {
    body = yaml.load(text)
  } catch (err) {
    return refuse('PARSE_ERROR', `the YAML does not parse: ${err.message}`)
  }
  if (!isMap(body)) return refuse('PARSE_ERROR', 'the file is not a map of fields')
  if (body.apiVersion !== 'invarn/v1') {
    return refuse('BAD_API_VERSION', `apiVersion is ${JSON.stringify(body.apiVersion)}; it must be invarn/v1`)
  }
  if (body.kind !== 'workflow') return refuse('PARSE_ERROR', `kind is ${JSON.stringify(body.kind)}; it must be workflow`)
  if (body.slug !== slug) {
    return refuse('PARSE_ERROR', `slug ${JSON.stringify(body.slug)} is not the folder's name (${slug})`)
  }
  if (TEAM_WORKFLOW_NAMES.includes(slug)) {
    return refuse('TEAM_WORKFLOW_NAME', `slug ${JSON.stringify(slug)} is the name of a project's own workflow; name the template for what it does`)
  }
  if (!isText(body.name) || !isText(body.description)) return refuse('PARSE_ERROR', 'name and description must be non-empty text')
  if (!PLATFORMS.includes(body.platform)) {
    return refuse('UNKNOWN_PLATFORM', `platform is ${JSON.stringify(body.platform)}; it must be one of ${PLATFORMS.join(', ')}`)
  }
  if (!PLATFORMS.includes(platform)) {
    return refuse('UNKNOWN_PLATFORM', `the platform folder ${JSON.stringify(platform)} must be one of ${PLATFORMS.join(', ')}`)
  }
  if (body.platform !== platform) {
    return refuse('PLATFORM_MISMATCH', `platform ${JSON.stringify(body.platform)} is not the platform folder (${platform})`)
  }
  if (body.purpose === undefined || body.purpose === null || body.purpose === '') {
    return refuse('MISSING_PURPOSE', `purpose is required: one of ${PURPOSES.join(', ')}`)
  }
  if (!PURPOSES.includes(body.purpose)) {
    return refuse('UNKNOWN_PURPOSE', `purpose is ${JSON.stringify(body.purpose)}; it must be one of ${PURPOSES.join(', ')}`)
  }
  const javaProblem = javaRangeProblem(body.java)
  if (javaProblem) return refuse('BAD_JAVA_RANGE', javaProblem)
  if (!Array.isArray(body.steps) || body.steps.length === 0) return refuse('PARSE_ERROR', 'steps must be a list of at least one step')

  // Checked over the whole step list, before any step's own checks, so it is the reason given.
  // The repository's owner removes this rule by hand when the release page step is accepted again.
  if (!releasePageStepAccepted) {
    const i = body.steps.findIndex((s) => isMap(s) && s.kind === RELEASE_PAGE_STEP)
    if (i >= 0) {
      return refuse('RELEASE_PAGE_STEP', `steps[${i}] is the release page step (${RELEASE_PAGE_STEP}); it is not accepted in workflow templates until further notice`)
    }
  }

  const fillable = FILLED_BY_SCANNER[body.platform] ?? []
  const steps = []
  for (const [i, raw] of body.steps.entries()) {
    const at = `steps[${i}]`
    if (!isMap(raw)) return refuse('PARSE_ERROR', `${at} must be a map`)
    const extra = Object.keys(raw).filter((k) => !STEP_FIELDS.includes(k))
    if (extra.length > 0) return refuse('PARSE_ERROR', `${at} has field(s) a step may not have: ${extra.join(', ')}`)
    if (!isText(raw.kind)) return refuse('PARSE_ERROR', `${at}.kind must name a step`)
    if (raw.kind === SCRIPT_STEP) {
      return refuse('SCRIPT_STEP', `${at} is the general script step; a workflow template uses named steps only`)
    }
    if (raw.kind === ANY_LANE_STEP) {
      return refuse('ANY_LANE_STEP', `${at} is the step that runs any lane of the release tool; a workflow template uses named steps only`)
    }
    // UNKNOWN_STEP is not checked here (see the top of this file).
    if (raw.title !== undefined && !isText(raw.title)) return refuse('PARSE_ERROR', `${at}.title must be non-empty text when given`)
    if (raw.inputs !== undefined && !isMap(raw.inputs)) return refuse('PARSE_ERROR', `${at}.inputs must be a map when given`)
    if (raw.needs !== undefined) {
      if (!isMap(raw.needs)) return refuse('PARSE_ERROR', `${at}.needs must be a map when given`)
      const extraNeeds = Object.keys(raw.needs).filter((k) => k !== 'variables' && k !== 'secrets')
      if (extraNeeds.length > 0) return refuse('PARSE_ERROR', `${at}.needs may hold only variables and secrets, not ${extraNeeds.join(', ')}`)
      if (envNames(raw.needs.variables) === null) return refuse('PARSE_ERROR', `${at}.needs.variables must be a list of UPPER_SNAKE names`)
      if (envNames(raw.needs.secrets) === null) return refuse('PARSE_ERROR', `${at}.needs.secrets must be a list of UPPER_SNAKE names`)
    }
    const skippedUntilSet = envNames(raw.skipped_until_set)
    if (skippedUntilSet === null) return refuse('PARSE_ERROR', `${at}.skipped_until_set must be a list of UPPER_SNAKE names`)
    const filledByScanner = envNames(raw.filled_by_scanner)
    if (filledByScanner === null) return refuse('PARSE_ERROR', `${at}.filled_by_scanner must be a list of UPPER_SNAKE names`)
    const unfillable = filledByScanner.find((n) => !fillable.includes(n))
    if (unfillable) {
      return refuse(
        'NOT_FILLED_BY_SCANNER',
        `${at}.filled_by_scanner lists ${unfillable}, which Invarn does not fill for a ${body.platform} project (it fills: ${fillable.join(', ')})`,
      )
    }
    const inputs = raw.inputs ?? {}
    const braced = bracedReference(inputs)
    if (braced) return refuse('BRACED_REFERENCE', `${at}.${braced}`)
    const open = openInput(raw.kind, inputs, filledByScanner)
    if (open) return refuse(open.reason, `${at}.${open.detail}`)
    if (raw.signing !== undefined && !SIGNINGS.includes(raw.signing)) {
      return refuse('UNKNOWN_SIGNING', `${at}.signing is ${JSON.stringify(raw.signing)}; the only value is ${SIGNINGS.join(', ')}`)
    }
    if (raw.signing !== undefined && !SIGNING_BUILD_STEPS.includes(raw.kind)) {
      return refuse('SIGNING_NOT_ON_A_BUILD_STEP', `${at}.signing is on ${raw.kind}; only ${SIGNING_BUILD_STEPS.join(' or ')} may carry it`)
    }
    steps.push({
      kind: raw.kind,
      ...(isText(raw.title) ? { title: raw.title.trim() } : {}),
      inputs,
      skippedUntilSet,
      ...(raw.signing !== undefined ? { signing: raw.signing } : {}),
    })
  }

  for (const [i, s] of steps.entries()) {
    if (s.skippedUntilSet.length > 0 && APP_BUILD_STEPS.includes(s.kind)) {
      return refuse('SKIPPED_APP_BUILD', `steps[${i}] (${s.kind}) builds the app and may never be marked skipped_until_set`)
    }
  }
  // SKIPPED_STEP_FEEDS_A_STEP is not checked here (see the top of this file).

  const signing = signingGap(steps)
  if (signing) return refuse(signing.reason, signing.detail)

  // Stricter than Invarn (see the top of this file).
  const unknown = Object.keys(body).filter((k) => !TOP_LEVEL_FIELDS.includes(k))
  if (unknown.length > 0) return refuse('UNKNOWN_FIELD', `top-level field(s) a workflow template may not have: ${unknown.join(', ')}`)
  if (typeof body.version !== 'string' || !VERSION.test(body.version)) {
    return refuse('BAD_VERSION', `version is ${JSON.stringify(body.version)}; write it as text like "1.0.0"`)
  }

  return { ok: true, template: { slug, platform: body.platform, purpose: body.purpose, version: body.version, steps } }
}

/**
 * A variable's name as the build tool reads it: a capital letter or underscore, then capital letters, digits and
 * underscores. A plain `$NAME` ends at the first character that is not one of those, so `:$MODULEapp:x` reads `MODULE`
 * followed by the text `app`, and `bundle$FLAVORRelease` reads `FLAVORR`.
 */
const NAME = '[A-Z_][A-Z0-9_]*'

/**
 * A variable read through braces, `${NAME}`. A template reads a variable as `$NAME`, never `${NAME}`. An earlier step's
 * output (`${{ … }}`) and a lower-case `${name}` do not match.
 */
export const BRACED_REFERENCE = new RegExp(`\\$\\{${NAME}\\}`)

const REFERENCE_FORMS = {
  plain: new RegExp(`\\$(${NAME})`, 'g'),
  braced: new RegExp(`\\$\\{(${NAME})\\}`, 'g'),
}

/**
 * Every variable a text reads in one form (`plain`: `$NAME`, `braced`: `${NAME}`), in order, as `{ ref, name, index }`.
 * The one place this checker takes a variable's name out of a step input.
 */
export function references(text, form) {
  return [...text.matchAll(REFERENCE_FORMS[form])].map((m) => ({ ref: m[0], name: m[1], index: m.index }))
}

/** Where a step's inputs, at any depth, read a variable through braces, or null. */
function bracedReference(inputs) {
  for (const [input, value] of Object.entries(inputs)) {
    for (const text of strings(value)) {
      const [first] = references(text, 'braced')
      if (first) {
        const plain = `$${first.name}`
        return `inputs.${input} reads ${first.ref}; write ${plain} without braces. A name ends at the first character that is not a capital letter, digit or underscore, so ${plain} must stand where a name can end`
      }
    }
  }
  return null
}

/** The text with every plain `$NAME` the step marks `filled_by_scanner` taken out. */
function withoutMarkedNames(text, filledByScanner) {
  let out = ''
  let at = 0
  for (const r of references(text, 'plain')) {
    if (!filledByScanner.includes(r.name)) continue
    out += text.slice(at, r.index)
    at = r.index + r.ref.length
  }
  return out + text.slice(at)
}

/** Why a step's inputs are open-ended, or null. */
function openInput(kind, inputs, filledByScanner) {
  for (const [input, value] of Object.entries(inputs)) {
    if (kind === APP_STORE_UPLOAD && input === APP_STORE_OPTIONS) {
      return { reason: 'APP_STORE_OPTIONS', detail: `inputs.${input} is set; a workflow template never sets the App Store upload step's options` }
    }
    if (kind === RELEASE_PAGE_STEP && input === GENERATED_NOTES_INPUT) {
      return { reason: 'GENERATED_NOTES', detail: `inputs.${input} is set; a workflow template never has release notes generated from commits` }
    }
    if (FREE_ARGUMENT_INPUTS.includes(input)) {
      return { reason: 'FREE_ARGUMENTS_INPUT', detail: `inputs.${input} is set; a workflow template never sets a free arguments input` }
    }
    if (TASK_INPUTS.includes(input)) {
      for (const text of strings(value)) {
        // Drop the variables the step marks filled_by_scanner, each read as the build tool reads it; any `$` left is
        // something else read at build time.
        const rest = withoutMarkedNames(text, filledByScanner)
        const free = rest.match(/\$(\{\{[^}]*\}\}|\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Z_][A-Z0-9_]*|[A-Za-z_][A-Za-z0-9_]*|.?)/)
        if (free) {
          return {
            reason: 'FREE_TASK_OR_SCHEME',
            detail: `inputs.${input} reads ${free[0]}; write the task or scheme in the template, or read it from a variable the step marks filled_by_scanner`,
          }
        }
      }
    }
  }
  return null
}

/** Why a template would not be given what its store steps need, or null. */
function signingGap(steps) {
  for (const [i, s] of steps.entries()) {
    if (STORE_UPLOADS.includes(s.kind) && s.skippedUntilSet.length > 0) {
      return {
        reason: 'STORE_UPLOAD_SKIPPED',
        detail: `steps[${i}] (${s.kind}) uploads to a store and may not be marked skipped_until_set: a build without it would not be signed for the store`,
      }
    }
  }

  // A template is signed for Google Play when it uploads there or a build step says `signing: release`.
  const signedForPlay = steps.some((s) => s.signing === 'release' || s.kind === GOOGLE_PLAY_UPLOAD)
  if (!signedForPlay) {
    const i = steps.findIndex((s) => s.kind === 'android-build-number' && String(s.inputs.source ?? '').trim() === 'google-play')
    if (i >= 0) {
      return {
        reason: 'PLAY_VERSION_WITHOUT_UPLOAD',
        detail: `steps[${i}] (android-build-number) asks Google Play for the version code, but the template neither uploads to Google Play nor has a build step with signing: release`,
      }
    }
  }

  const upload = steps.findIndex((s) => s.kind === APP_STORE_UPLOAD)
  if (upload >= 0) {
    const signs =
      steps.some(
        (s) =>
          (s.kind === 'certificate-installer' && s.inputs.certificate_base64 == null && s.inputs.certificate_url == null) ||
          (s.kind === 'xcode-archive' && String(s.inputs.automatic_code_signing ?? '').trim() === 'installed-files'),
      ) || IOS_SIGNING_NAMES.test(JSON.stringify(steps.map((s) => ({ ...(s.title ? { title: s.title } : {}), inputs: s.inputs }))))
    if (!signs) {
      return {
        reason: 'APP_STORE_UPLOAD_WITHOUT_SIGNING',
        detail: `steps[${upload}] (${APP_STORE_UPLOAD}) uploads to App Store Connect, but no step signs the app`,
      }
    }
  }
  return null
}

/**
 * The fixed part of a template: which steps, in which order, what each is skipped until, and whether it signs. A later
 * version of a template must keep it exactly; a different list is a new template under its own slug.
 */
export function fixedShape(template) {
  return template.steps.map((s) => {
    const signs = s.signing ? ` (signs a ${s.signing})` : ''
    if (s.skippedUntilSet.length === 0) return `${s.kind}${signs}`
    return `${s.kind} (skipped until ${[...new Set(s.skippedUntilSet)].sort().join(', ')})${signs}`
  })
}

/** Compare two versions (`1.2.0`, `1.2.0-rc.1`); a pre-release sorts before its release. */
export function compareVersions(a, b) {
  const [ma, pa = ''] = a.split('-', 2)
  const [mb, pb = ''] = b.split('-', 2)
  const na = ma.split('.').map(Number)
  const nb = mb.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (na[i] !== nb[i]) return na[i] - nb[i]
  if (pa === pb) return 0
  if (pa === '') return 1
  if (pb === '') return -1
  return pa < pb ? -1 : 1
}

const ALLOWED_LOOSE_FILES = new Set(['README.md', '.gitkeep'])

/**
 * Check every workflow template under `<root>/workflows/`, and that no workflow template sits under `<root>/templates/`.
 * Answers `{ checked, problems }`: the files that passed, and one `{ file, reason, detail }` per problem.
 */
export function checkRepository(root) {
  const checked = []
  const problems = []
  const problem = (file, reason, detail) => problems.push({ file: path.relative(root, file) || file, reason, detail })

  // A workflow template under templates/ would be tagged like a protocol template and refused.
  const protocols = path.join(root, 'templates')
  if (fs.existsSync(protocols)) {
    for (const file of yamlFiles(protocols)) {
      let body
      try {
        body = yaml.load(fs.readFileSync(file, 'utf8'))
      } catch {
        continue // a protocol template's own check reports this
      }
      if (isMap(body) && body.kind === 'workflow') {
        problem(
          file,
          'WORKFLOW_OUTSIDE_PLATFORM_FOLDER',
          `a workflow template lives in workflows/<platform>/<slug>/ and is tagged <platform>/<slug>@<version>, never under templates/`,
        )
      }
    }
  }

  const workflows = path.join(root, 'workflows')
  if (!fs.existsSync(workflows)) return { checked, problems }

  for (const p of fs.readdirSync(workflows, { withFileTypes: true })) {
    const platformDir = path.join(workflows, p.name)
    if (!p.isDirectory()) {
      if (!ALLOWED_LOOSE_FILES.has(p.name)) problem(platformDir, 'STRAY_FILE', 'workflows/ holds one folder per platform')
      continue
    }
    if (!PLATFORMS.includes(p.name)) {
      problem(platformDir, 'UNKNOWN_PLATFORM', `the platform folder ${JSON.stringify(p.name)} must be one of ${PLATFORMS.join(', ')}`)
      continue
    }
    for (const s of fs.readdirSync(platformDir, { withFileTypes: true })) {
      const dir = path.join(platformDir, s.name)
      if (!s.isDirectory()) {
        if (!ALLOWED_LOOSE_FILES.has(s.name)) problem(dir, 'STRAY_FILE', `workflows/${p.name}/ holds one folder per template`)
        continue
      }
      checkTemplateFolder(dir, p.name, s.name, checked, problem)
    }
  }
  return { checked, problems }
}

function checkTemplateFolder(dir, platform, slug, checked, problem) {
  if (!SLUG.test(slug)) {
    problem(dir, 'PARSE_ERROR', `the folder name ${JSON.stringify(slug)} cannot be a tag: use lower-case letters, digits and dashes`)
    return
  }
  const read = (file) => {
    const text = fs.readFileSync(file, 'utf8')
    const result = checkWorkflowTemplate(text, { platform, slug })
    if (!result.ok) problem(file, result.reason, result.detail)
    else checked.push(file)
    return { text, result }
  }

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'template.yaml' || entry.name === 'versions' || ALLOWED_LOOSE_FILES.has(entry.name)) continue
    problem(path.join(dir, entry.name), 'STRAY_FILE', 'a template folder holds template.yaml and versions/ only')
  }

  const headFile = path.join(dir, 'template.yaml')
  if (!fs.existsSync(headFile)) {
    problem(dir, 'PARSE_ERROR', 'the folder has no template.yaml')
    return
  }
  const head = read(headFile)

  const versionsDir = path.join(dir, 'versions')
  const snapshots = []
  if (fs.existsSync(versionsDir)) {
    for (const entry of fs.readdirSync(versionsDir, { withFileTypes: true })) {
      const file = path.join(versionsDir, entry.name)
      const m = entry.isFile() ? entry.name.match(/^(.+)\.yaml$/) : null
      if (!m || !VERSION.test(m[1])) {
        if (!ALLOWED_LOOSE_FILES.has(entry.name)) problem(file, 'STRAY_FILE', 'versions/ holds <version>.yaml files only')
        continue
      }
      const snap = read(file)
      if (snap.result.ok && snap.result.template.version !== m[1]) {
        problem(file, 'BAD_VERSION', `the file is named ${m[1]} but its version is ${snap.result.template.version}`)
        continue
      }
      snapshots.push({ version: m[1], ...snap })
    }
  }

  if (head.result.ok) {
    const own = snapshots.find((s) => s.version === head.result.template.version)
    if (!own) {
      problem(
        headFile,
        'SNAPSHOT_MISSING',
        `versions/${head.result.template.version}.yaml is missing: copy template.yaml there byte for byte before tagging`,
      )
    } else if (own.text !== head.text) {
      problem(headFile, 'SNAPSHOT_DIFFERS', `versions/${own.version}.yaml differs from template.yaml; a snapshot is never edited once tagged`)
    }
  }

  // What is fixed in the first version is fixed in every later one.
  const readable = snapshots.filter((s) => s.result.ok).sort((a, b) => compareVersions(a.version, b.version))
  const all = head.result.ok ? [...readable, { version: 'template.yaml', result: head.result, file: headFile }] : readable
  if (all.length > 1) {
    const first = fixedShape(all[0].result.template).join(', ')
    for (const later of all.slice(1)) {
      const now = fixedShape(later.result.template).join(', ')
      if (now !== first) {
        problem(
          later.version === 'template.yaml' ? headFile : path.join(versionsDir, `${later.version}.yaml`),
          'STEPS_CHANGED',
          `steps [${now}] differ from version ${all[0].version}'s [${first}]; a different list is a new template under its own slug`,
        )
      }
    }
  }
}

function yamlFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...yamlFiles(full))
    else if (entry.name.endsWith('.yaml') || entry.name.endsWith('.yml')) out.push(full)
  }
  return out
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2] ?? '.')
  const { checked, problems } = checkRepository(root)
  for (const file of checked) console.log(`✓ ${path.relative(root, file)}`)
  for (const p of problems) console.error(`✗ ${p.file}: ${p.reason} — ${p.detail}`)
  if (problems.length > 0) {
    console.error(`\n${problems.length} problem(s) in workflow templates.`)
    process.exit(1)
  }
  console.log(checked.length === 0 ? 'No workflow templates yet.' : `\nAll ${checked.length} workflow template file(s) valid.`)
}
