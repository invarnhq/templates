# Contributing to Invarn Templates

## v1 — Invarn-maintainers only

External pull requests are not accepted in v1. The repo is operationally open (anyone can read, fork, audit) but commit access is restricted to Invarn engineers.

**Why:** Templates execute arbitrary shell on Invarn's runner image. A malicious template = supply-chain foothold on every dispatch that uses it. Until the validation + security-review process is hardened, the surface stays internal.

**v2** (when external contributions open): the same flow below applies, plus required Invarn-maintainer approval and a sandboxed security-scan pass.

## Author a new template

1. **Decide the slug**: kebab-case, stack-prefixed (`ios-pr-gate`, `android-release-bundle`). Slugs are stable forever — they're stamped onto `Agent.seededFromTemplate` and `Protocol.templateSlug` in Invarn's DB.

2. **Create `templates/<slug>/template.yaml`** following [`SCHEMA.md`](SCHEMA.md). Start at `version: 1.0.0`.

3. **Pick a fixture** under `fixtures/<fixture-slug>/`. If none matches your template's repo shape (e.g. you need a multi-flavor Android fixture and only `android-single` exists), add a new fixture under `fixtures/` in the same PR.

4. **Annotate the template's expected outcome** via a frontmatter comment:
   ```yaml
   # fixture: ios-spm
   # expected_outcome: passed
   apiVersion: invarn/v1
   ...
   ```
   `expected_outcome` is one of `passed`, `failed`, or `failed_with_structured`. For `failed_with_structured`, the validator additionally asserts that `structured_failures` contains at least one entry.

5. **Local smoke check** (until the dispatch-validator script lands): paste your `template.yaml` into a working Invarn dev environment, manually dispatch the seeded `Protocol` against the matching fixture, confirm the outcome.

6. **Open a PR.** CI runs the schema-validation workflow. Once dispatch-validation lands in CI, that runs too.

7. **Release.** After merge to `main`, tag the release: `git tag <slug>@<version>`, push. The `release.yml` workflow snapshots the current `templates/<slug>/template.yaml` into `templates/<slug>/versions/<version>.yaml`.

## Update an existing template

1. Decide the bump (patch / minor / major — see [`SCHEMA.md`](SCHEMA.md#versioning)).
2. Edit `templates/<slug>/template.yaml`. Bump the `version` field.
3. Update local smoke notes + open PR.
4. On merge, tag `<slug>@<new-version>`.

The cron sync in Invarn picks up the new version on its next run. Dashboard users see a "Template updated" badge on their seeded `ProtocolRow` and can apply the diff via the existing Reset-to-defaults UI.

**Don't edit `versions/*.yaml` files directly** — they're write-once archives. The release workflow is the only thing that writes there.

## Workflow templates

A workflow template is a named, fixed, ordered list of build steps that a project can add as one of its workflows. It is a second kind of template, beside the protocol templates under `templates/`, with its own folder, tag and rules.

**Folder and tag.**

```
workflows/<platform>/<slug>/template.yaml
workflows/<platform>/<slug>/versions/<version>.yaml
```

Released with the tag `<platform>/<slug>@<version>`, for example `android/static-analysis-detekt@1.0.0`. The platform is one of `ios`, `android`, `kmm`, `react-native`, `flutter`, `expo`. The same slug may be published for more than one platform. A workflow template never goes under `templates/` and is never tagged `<slug>@<version>`.

**The file.**

```yaml
apiVersion: invarn/v1
kind: workflow
slug: static-analysis-detekt        # the folder's name
version: 1.0.0                      # the tag's version
platform: android                   # the platform folder
purpose: pull-requests              # pull-requests, testers, store, release or health
name: "Static analysis with Detekt"
description: "Runs the project's Detekt check."
steps:                              # at least one, run in this order
  - kind: detekt                    # a step the build tool has
    title: Run Detekt               # optional plain title
    inputs:                         # optional, as the step takes them
      project_location: $PROJECT_LOCATION
    filled_by_scanner: [PROJECT_LOCATION]
```

Those nine top-level fields, all required, and one optional field, `java`, and no others.

`java` states which Java the template runs on, written beside `steps` with one or both bounds, each a whole Java major from 8 to 99:

```yaml
java:
  max: 22        # the newest Java the template runs on
  min: 17        # optional: the oldest
```

Leave it out when the template runs on any Java. A project's copy builds on the project's own Java when it is inside the range; otherwise on the newest Java the project can build on that is inside it. When none is, the template cannot be added to that project. A later version may change the range.

A step may also have:

- `needs: { variables: [...], secrets: [...] }`: what the step reads.
- `skipped_until_set: [NAME, ...]`: the step is skipped, not broken, until each name is set. Never on a step that builds the app, and never on a store upload.
- `filled_by_scanner: [NAME, ...]`: variables Invarn fills in for each project when it is set up. Only the names Invarn fills for the template's platform may be listed (see `FILLED_BY_SCANNER` in `scripts/check-workflow-templates.mjs`).
- `signing: release`: on a `gradle-build` or `android-build` step only, for a signed release that goes to no store. A template that uploads to a store is signed for it by its upload step.

**Reading a variable.** An input reads a variable as `$NAME`, never `${NAME}`. A plain name ends at the first character that is not a capital letter, digit or underscore, so `$NAME` must stand where a name can end: `:$MODULE:assembleDebug` reads `MODULE`, but `bundle$BUILD_TYPERelease` reads `BUILD_TYPER`. A value that must run straight into a capital letter, digit or underscore cannot be written; the variable must hold the whole value. There is no escape syntax. An earlier step's output, `${{ ... }}`, is not a variable and is not affected.

**The release page step.** The `github-release` step is not accepted in workflow templates for now. A template that holds it is refused until further notice.

**What is fixed.** Which steps, in which order, what each is skipped until, and whether it signs never change once a version is released. A later version may correct titles, inputs and needs. A different list of steps is a new template under a new slug.

**What is refused** (by name, as Invarn reports it):

| Reason | When |
|--|--|
| `UNKNOWN_PLATFORM` | The platform, or the platform folder, is not one of the six. |
| `PLATFORM_MISMATCH` | `platform` is not the platform folder. |
| `WORKFLOW_OUTSIDE_PLATFORM_FOLDER` | A workflow template under `templates/`, or tagged `<slug>@<version>`. |
| `TEAM_WORKFLOW_NAME` | The slug is the name of a project's own workflow (`primary`, `debug`, `install`, `store`, `install-android`, `store-android`, `install-ios`, `store-ios`). |
| `MISSING_PURPOSE`, `UNKNOWN_PURPOSE` | No purpose, or not one of the five. |
| `BAD_JAVA_RANGE` | `java` is not a map holding only `min` and/or `max`, states neither, a bound is not a whole number from 8 to 99, or `min` is above `max`. |
| `SCRIPT_STEP`, `ANY_LANE_STEP` | The general `script` step, or the `fastlane` step that runs any lane. Named steps only. |
| `RELEASE_PAGE_STEP` | The template holds the release page step (`github-release`), which is not accepted for now. Checked over the whole step list before any step's own checks. |
| `BRACED_REFERENCE` | Any input, at any depth, reads a variable through braces (`${NAME}`). Write `$NAME`. Checked before the other input rules. |
| `APP_STORE_OPTIONS` | The App Store upload step's `options` input is set, to anything. |
| `GENERATED_NOTES` | The release page step's `generate_notes` input is set, to anything: a workflow template never has release notes generated from commits. |
| `FREE_ARGUMENTS_INPUT` | A free arguments input is set (`gradle_options`, `arguments`, `carthage_options`, `additional_build_params`, `ios_additional_params`, `android_additional_params`, `additional_params`, `xcodebuild_options`). |
| `FREE_TASK_OR_SCHEME` | A `gradle_task` or `scheme` reads anything other than a variable the step lists under `filled_by_scanner`. |
| `NOT_FILLED_BY_SCANNER` | `filled_by_scanner` lists a name Invarn does not fill for the platform. |
| `UNKNOWN_SIGNING`, `SIGNING_NOT_ON_A_BUILD_STEP` | `signing` is not `release`, or is on a step other than `gradle-build` or `android-build`. |
| `SKIPPED_APP_BUILD`, `STORE_UPLOAD_SKIPPED` | A step that builds the app, or a store upload, is marked `skipped_until_set`. |
| `PLAY_VERSION_WITHOUT_UPLOAD` | `android-build-number` asks Google Play for the version code, but the template neither uploads to Google Play nor has a step with `signing: release`. |
| `APP_STORE_UPLOAD_WITHOUT_SIGNING` | The template uploads to App Store Connect but no step signs the app. |
| `STEPS_CHANGED` | A version changes what is fixed. |
| `UNKNOWN_STEP`, `SKIPPED_STEP_FEEDS_A_STEP` | A step the build tool does not have, or a step that always runs reading what a skipped step hands on. Not checked in this repository: it needs the build tool's step list. |
| `PARSE_ERROR`, `BAD_API_VERSION` | The YAML does not parse, a field has the wrong shape, `slug` is not the folder's name, or `apiVersion` is not `invarn/v1`. |

**Check and release.**

1. Write `template.yaml`, then copy it byte for byte to `versions/<version>.yaml` in the same change. Invarn reads only the snapshot, at the tagged commit, so it must be committed before the tag; the release workflow does not write it for a workflow template.
2. Run `npm install --no-save js-yaml@4`, then `node --test scripts/test/check-workflow-templates.test.mjs` and `node scripts/check-workflow-templates.mjs`. CI runs the same.
3. After merge to `main`, tag the merge commit with an annotated, signed tag: `git tag -s '<platform>/<slug>@<version>' -m '<platform>/<slug> <version>' main`, and push it. An unsigned tag is skipped. The release workflow checks that the tagged commit holds the template and its identical snapshot.

## Add a new fixture

Each fixture is a real, minimal CI fixture that templates can validate against. Goals:

- **Real**: actually buildable / testable on Invarn's runner.
- **Minimal**: ≤ 500 LOC, ≤ 3-minute build time on the standard Invarn runner.
- **Deterministic**: same outcome every run, no flakes.

iOS / KMM fixtures generate their `.xcodeproj` via [XcodeGen](https://github.com/yonaskolb/XcodeGen) — the `project.yml` is checked in, the generated `.xcodeproj` is gitignored. Run `xcodegen generate` before dispatching against the fixture (the future validator script will do this automatically).

Add a `README.md` to each new fixture describing its shape, what templates target it, and any setup commands (e.g. `xcodegen generate`).

## Review checklist (for maintainers)

Before merging a template PR:

- [ ] Template parses; `apiVersion: invarn/v1`.
- [ ] `slug` matches an existing or newly-added `templates/<slug>/` directory.
- [ ] `version` is bumped if this is an update (not the first PR).
- [ ] `requires_env` is complete — every `${VAR}` reference in `inputs` is listed.
- [ ] Mobile templates use typed cibuild steps (no `kind: script`).
- [ ] `requires_when` predicates reference documented `DetectorFacts` keys.
- [ ] Fixture mapping (`# fixture: ...`) points at an existing fixture directory.
- [ ] PR description includes the local smoke-check evidence (build id or screenshot).
- [ ] No secrets are echoed by any command (`echo $SECRET`, `cat $SECRET_FILE`).
- [ ] No `curl | sh` or unaudited external script execution.
- [ ] Network access is limited to standard package registries (`api.cocoapods.org`, `maven.google.com`, `repo1.maven.org`, `objects.githubusercontent.com`, Apple's API hosts).

## Local development

Currently minimal — no `npm install` step. Future tooling lands when the validator script (`scripts/validate-template.mjs`) is added:

```bash
# (planned, not yet implemented)
node scripts/validate-template.mjs templates/<slug>/template.yaml
```

For now, validate via the Invarn dev environment as described above.
