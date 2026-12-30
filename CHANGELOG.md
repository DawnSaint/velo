# Changelog

All notable changes to this project will be documented in this file.

See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [0.8.6](https://github.com/DawnSaint/velo/compare/v0.8.5...v0.8.6) (2026-12-30)


### Features

* **editor:** unify block horizontal scroll overlay, interactions, and edge fades ([577dbba](https://github.com/DawnSaint/velo/commit/577dbbaaf0a99e8791ad2a05a3e7ccec1bec85a2))
* **editor:** unify table column auto-width and resizing ([e903d24](https://github.com/DawnSaint/velo/commit/e903d245aec4949dfa2893ad6286aba7011fed8c))

## [0.8.5](https://github.com/DawnSaint/velo/compare/v0.8.4...v0.8.5) (2026-12-25)


### Features

* **editor:** add fold animations, unify frontmatter, and refine mermaid capsule and preview ([2564016](https://github.com/DawnSaint/velo/commit/256401650c3ee0a73593556f8624837e0ba2b3e4))
* **editor:** improve wide table layout, serialization consistency ([b125921](https://github.com/DawnSaint/velo/commit/b125921fe52269cee88155a6982a826c37b8440d))
* **editor:** redesign code block toolbar as floating capsule and refine fold preview ([e15cb87](https://github.com/DawnSaint/velo/commit/e15cb87bfcc1260b9b98e5dd7b8ab2e819b0fc3e))
* **sidebar:** refine workspace switcher, outline controls, and editor width ([7d70d6c](https://github.com/DawnSaint/velo/commit/7d70d6c813f83074e8d18a1f3161bd2edd684815))
* **ui:** add flicker-free theme transitions and keep inline code pills intact ([e65677e](https://github.com/DawnSaint/velo/commit/e65677e3b4383be52b664d7a721b1fec65fdeaca))


### Bug Fixes

* **editor:** refine pointer scroll, image selection, and inline source transitions ([f325cf3](https://github.com/DawnSaint/velo/commit/f325cf3300d816c3459c872a63872d09bf23d735))
* **export:** unify markdown parsing, fix dark mode, image scaling, pdf layout, and keep preview alive ([e345a2a](https://github.com/DawnSaint/velo/commit/e345a2a749e8fafcfccaa0c98918de79f2b4a715))

## [0.8.4](https://github.com/DawnSaint/velo/compare/v0.8.3...v0.8.4) (2026-12-17)


### Features

* **editor:** add comfortable scroll margins, bottom overscroll, and smooth cursor tracking ([4afaf6f](https://github.com/DawnSaint/velo/commit/4afaf6f2367b960ddafdc5f91dbf07fd780f8f22))
* **editor:** add image lightbox preview button and polish workspace search ui ([94b7f13](https://github.com/DawnSaint/velo/commit/94b7f13e9d1f8aae8134d19b0ab2a83f305744e3))
* **export:** polish export preview, pdf code pagination ([3b7a51b](https://github.com/DawnSaint/velo/commit/3b7a51bde1650b552119901a15350b2e75bda91e))
* **export:** unify export panels into live preview panel ([2f59484](https://github.com/DawnSaint/velo/commit/2f59484ede21f513b5c3f5a337b2aea676575450))
* **fonts:** enumerate system fonts in picker and drop bundled DejaVu Sans Mono ([a1d4dc0](https://github.com/DawnSaint/velo/commit/a1d4dc0351a7a65ae894ea8e4a39d5d948e94314))
* **settings:** simplify typography and save preferences ([93feaf2](https://github.com/DawnSaint/velo/commit/93feaf28c6a9249fbd5e1860cf50629d8e239bf0))
* **ui:** dedupe system fonts and unify focus styles ([c9b71c2](https://github.com/DawnSaint/velo/commit/c9b71c2e20990a20091542f7ed0c211e8d43d49d))


### Bug Fixes

* **export:** add pdf pagination slicing and extend svg vector rendering ([b957c1f](https://github.com/DawnSaint/velo/commit/b957c1f9166488e68ad30d4d06708c62cc6d2e30))
* **linux:** fix rendering artifacts, font fallback, dark shadow leak, and hide folder menu ([bf8bc76](https://github.com/DawnSaint/velo/commit/bf8bc7602cc892382f9c8b83d0140b1b70786fde))

## [0.8.3](https://github.com/DawnSaint/velo/compare/v0.8.2...v0.8.3) (2026-12-14)


### Features

* **i18n:** add core i18n engine and Phase 0 infrastructure ([426bde6](https://github.com/DawnSaint/velo/commit/426bde64fd1ee65065f01d214b504fd5bcc56d8d))
* **i18n:** complete Phase 3 export/native localization and Phase 4 CI tightening ([f431a71](https://github.com/DawnSaint/velo/commit/f431a71ec9a7c1cce93c937aad9b7f27abe78a08))
* **i18n:** localize ProseMirror and CodeMirror editor core ([2b97988](https://github.com/DawnSaint/velo/commit/2b97988bc186b818f49920a843798bdea690a93f))
* **i18n:** localize shell, settings, sidebar, stores, and composables ([6181fe0](https://github.com/DawnSaint/velo/commit/6181fe0810177327831794920b28918c6241cd0e))

## [0.8.2](https://github.com/DawnSaint/velo/compare/v0.8.1...v0.8.2) (2026-12-12)


### Features

* **editor:** polish source mode styling, folding, shortcuts, and code theme pairing ([d4548b9](https://github.com/DawnSaint/velo/commit/d4548b9f45f71bcd23fd52eba5e4559789a57da3))
* **notify:** add inline clickable segments and quick actions across toasts ([f9edb98](https://github.com/DawnSaint/velo/commit/f9edb98f03dc93644fe3ff2a8427ffcde132c2ca))
* **settings:** add keyboard shortcuts viewer and editor ([a48e768](https://github.com/DawnSaint/velo/commit/a48e76859da3661effca92d4da89bf9604d35f78))
* **settings:** redesign settings panel as centered modal overlay ([e0084e1](https://github.com/DawnSaint/velo/commit/e0084e1cd0ce11fe2097e7088ac623bda1df9c01))


### Bug Fixes

* **editor:** fix fold placeholder right-half click, support folded copy/cut, and preserve PDF empty lines ([6338cba](https://github.com/DawnSaint/velo/commit/6338cbadec6f2417e188d91fd2df3e1655db4286))
* **editor:** guard block auto-format, fix scroll unmount shift, and streamline agent docs ([8470afa](https://github.com/DawnSaint/velo/commit/8470afa9225ea79b32f7e54b9225de96cc4d2ee5))

## [0.8.1](https://github.com/DawnSaint/velo/compare/v0.8.0...v0.8.1) (2026-12-09)


### Features

* **editor:** add slash command quick-insert menu ([35a62a9](https://github.com/DawnSaint/velo/commit/35a62a9af53c5050a5e5a2d7e7aa3166a359ed17))
* **editor:** improve inline mark shortcuts and intercept webview hotkeys ([66863c6](https://github.com/DawnSaint/velo/commit/66863c61c1af7b30462a2bbed6c958883ec64de0))
* **editor:** keep inline formatting in source-edit mode and fix code-inside-link ([102c925](https://github.com/DawnSaint/velo/commit/102c9255cfd5e0078ce0e477a069c922d9403c98))
* **export:** render structured HTML blocks as native vector PDF and fix HTML export assets ([47a3801](https://github.com/DawnSaint/velo/commit/47a3801cbab63a97277cd3701bee17e76af8c45f))
* **ui:** add editor scroll edge fade and remove status capsule cursor readout ([da363ff](https://github.com/DawnSaint/velo/commit/da363ffd87cd66bf8667cbcd36d240d0c0320607))


### Bug Fixes

* **editor:** fix HTML block rendering, link navigation and initial selection ([3d0e91c](https://github.com/DawnSaint/velo/commit/3d0e91c7c0ecfaf2c6a4117e4702da17a465d704))

## [0.8.0](https://github.com/DawnSaint/velo/compare/v0.7.17...v0.8.0) (2026-12-08)


### Features

* **editor:** add mermaid lightbox preview, sidebar snap animation and inline atom fix ([7f43375](https://github.com/DawnSaint/velo/commit/7f43375c74dd46dddc92280bb1f30432a4bb0c4a))
* **editor:** add MxN table size picker for shortcut and context menu ([19a9bc8](https://github.com/DawnSaint/velo/commit/19a9bc874e1784fb2fea952f77b539a5fed7009e))
* **editor:** fix mermaid header, heading hardbreak split, scroll sync, and add copy path ([3a3e8b2](https://github.com/DawnSaint/velo/commit/3a3e8b2552574d143da8e79ece1fba8e29b10965))
* **export:** retire webview pdf export and refine pdf preview fidelity ([25a913d](https://github.com/DawnSaint/velo/commit/25a913d269381396f6fba263ae2e17e8a6ed2742))
* **sidebar:** polish file tree UX, context menus and startup skeletons ([488fd5a](https://github.com/DawnSaint/velo/commit/488fd5a8ae1380f6d230680d9da19ad0eae019a5))
* **ui:** complete zen layout mode and polish sidebar interactions ([fb82be8](https://github.com/DawnSaint/velo/commit/fb82be851b7cf5c3d3e18787a276e139e47f7247))
* **ui:** polish sidebar nav drag-reorder, tab boot restore and welcome screen ([45154c1](https://github.com/DawnSaint/velo/commit/45154c1b69208b084ee69f7cdf0c1ce75414f1a9))
* **ui:** redesign shell layout with island/zen modes and unified sidebar ([03aeb16](https://github.com/DawnSaint/velo/commit/03aeb16081b1cc349ba0dcc339f58327356714dc))


### Bug Fixes

* **tauri:** allow unix fs and asset scopes and remove uos portable build ([50c4cc9](https://github.com/DawnSaint/velo/commit/50c4cc916ed3038f97886be77c86456edc67e785))

## [0.7.17](https://github.com/DawnSaint/velo/compare/v0.7.16...v0.7.17) (2026-11-28)


### Features

* **diff:** add hunk navigation, unified overview ruler, and two-color preview diff ([123d08a](https://github.com/DawnSaint/velo/commit/123d08a1774b0dbf631c1fb3581c250a7dd8a3a7))
* **editor:** add Google Sans and Google Sans Code fonts and improve mono fallback ([2326701](https://github.com/DawnSaint/velo/commit/23267019c1b5c3a2c3d26b5a31181f8f5bff9ab2))
* **export:** add rustybuzz shaping for emoji sequences and kerning in pdf preview ([f452482](https://github.com/DawnSaint/velo/commit/f4524825c3da489fdce1d2409ad5de4844e0894e))
* **export:** add Type3 color emoji and soft-mask gradients to pdf preview ([5c3bebd](https://github.com/DawnSaint/velo/commit/5c3bebdcda673c42dc733373e0ed8277e7fc7cbb))
* **export:** support dynamic editor fonts in pdf preview and keep window controls accessible over modals ([8e66bee](https://github.com/DawnSaint/velo/commit/8e66bee2879ab42baab55a2e621d635306d2d4cb))


### Bug Fixes

* **editor:** preserve raw markdown slices and prevent silent document mutations ([13c1d89](https://github.com/DawnSaint/velo/commit/13c1d897bd16ed0e78049dd1af68e9e6fb41bdd9))
* **editor:** support backslash escapes, bold-italic nesting, and updater fallback ([15f9ff9](https://github.com/DawnSaint/velo/commit/15f9ff98692cc03e470282c62f10e703003605e6))
* **updater:** use rust checkUpdate to avoid webview cors failure ([90b3897](https://github.com/DawnSaint/velo/commit/90b38973dd8f693b5511de013c229277032d9b5e))


### Performance Improvements

* **build:** optimize binary size and lazy-load settings and diff views ([040f7ed](https://github.com/DawnSaint/velo/commit/040f7edfdc076838db93645d26520e4643007384))

## [0.7.16](https://github.com/DawnSaint/velo/compare/v0.7.15...v0.7.16) (2026-11-25)


### Features

* **editor:** adapt table column widths to content and fix diff loading races ([3dc70c0](https://github.com/DawnSaint/velo/commit/3dc70c01853b5963a204f7ef58b0f524c6f9e649))
* **editor:** add image context menu ([bfc3ebe](https://github.com/DawnSaint/velo/commit/bfc3ebe156133930e1104434238acc65035620a9))
* **editor:** add mermaid preview context menu with copy, cut, export and delete actions ([b91c8d3](https://github.com/DawnSaint/velo/commit/b91c8d3fe8ac2447f6dea2c1664513c0dbe80b84))
* **export:** add cross-platform pdf preview and export ([a0ed3ae](https://github.com/DawnSaint/velo/commit/a0ed3aeeb2f880159c395694621a5dc52ca5f9c9))
* **export:** add docx export and an in-app export panel ([bc9e57e](https://github.com/DawnSaint/velo/commit/bc9e57e75a7be5f13956424e58a77d1c947aaf94))
* **export:** add png/jpeg image export and refine export panel interactions ([818efb8](https://github.com/DawnSaint/velo/commit/818efb89164eacadad5505539e557bdb71e76609))
* **export:** align pdf preview layout with the editor ([8879371](https://github.com/DawnSaint/velo/commit/8879371273e64722038c0bad286ec02679cf5873))
* **export:** render katex formulas as pdf vectors from measured dom geometry ([61d5f07](https://github.com/DawnSaint/velo/commit/61d5f079f7ea71299570e5f0be523e2e30787cbb))
* **sidebar:** replace orphan group with broken-ref detection and add an image preview lightbox ([a2b228c](https://github.com/DawnSaint/velo/commit/a2b228c1adac6b61b889d4de955ebfd373e918e8))


### Bug Fixes

* **export:** load PDF print HTML via asset protocol and inline fonts on demand ([aae46ba](https://github.com/DawnSaint/velo/commit/aae46ba80e54347daf55d9e3e5932d8b71ca4019))
* **sidebar:** refresh git history without rebuilding the diff list ([e4e5035](https://github.com/DawnSaint/velo/commit/e4e5035b605bdb1f70f5aba623f76bd1241cc1ed))

## [0.7.15](https://github.com/DawnSaint/velo/compare/v0.7.14...v0.7.15) (2026-11-13)


### Features

* **app:** add in-app confirm dialog and prune stale recent entries ([9d6d200](https://github.com/DawnSaint/velo/commit/9d6d200a23cf21abdd96eb57815395b0cb8fb8c0))
* **app:** replace remaining native confirm dialogs with in-app confirmations ([efc3aec](https://github.com/DawnSaint/velo/commit/efc3aecad53d3b72d79696af5fbca90c23155931))
* **editor:** preserve character entities in wysiwyg and make search hits navigable ([c460fa4](https://github.com/DawnSaint/velo/commit/c460fa4f5e1c69eff56b13fdbe5169d8d4401d28))
* **editor:** unify broken-image fallback across editor and diff previews ([9d82dc7](https://github.com/DawnSaint/velo/commit/9d82dc7c09bb2d5d46a5efeb0b19c3ccfd249b29))


### Bug Fixes

* **app:** eliminate large-folder startup hangs and first-paint flashes ([089fb46](https://github.com/DawnSaint/velo/commit/089fb46ca3cc2c3a8bd29e52a0102d73e854d6a7))
* **editor:** decolorize inline code and keep find matches aligned with the rendered doc ([4179b60](https://github.com/DawnSaint/velo/commit/4179b60c1f170d7ec98cb8b6126542e58bad594b))
* **editor:** keep outline in sync with content and refine WYSIWYG diff markers ([32e78e0](https://github.com/DawnSaint/velo/commit/32e78e0722d14fd4d75cbe32241e3db72d516271))
* **editor:** stop character-entity pollution, preserve legacy docs, and fix paste and code headers ([7dd84bc](https://github.com/DawnSaint/velo/commit/7dd84bc0b95c6b2f10ef50d0c61473a7e0c3dec8))


### Performance Improvements

* **editor:** keep source mode input off full-document highlighting ([384603a](https://github.com/DawnSaint/velo/commit/384603a858a88b11f36af172dac914f83de5d337))
* **editor:** serialize markdown incrementally by top-level block ([c213093](https://github.com/DawnSaint/velo/commit/c213093f9d776f5d53c578bcd5d096b064fa995d))
* **tauri:** sink workspace search, quick-open scan and git history into rust ([946079c](https://github.com/DawnSaint/velo/commit/946079c28cf3e993a3e9f0dbdb90c9fb52b5cfe4))

## [0.7.14](https://github.com/DawnSaint/velo/compare/v0.7.13...v0.7.14) (2026-11-07)


### Features

* **editor:** add status bar unsaved-diff entry and fix diff view defects ([16aa3b3](https://github.com/DawnSaint/velo/commit/16aa3b366f98d2bc869841b0399a412e395acee7))
* **editor:** add WYSIWYG diff view with block tree diff and inline char-level diff ([0e82bd4](https://github.com/DawnSaint/velo/commit/0e82bd451ca3d7218d003ab45622925db7693941))
* **editor:** rework WYSIWYG diff markers into line semantics with grouped frames ([4e36ff4](https://github.com/DawnSaint/velo/commit/4e36ff4ae0a99ce5a2f3ff74a6a6f39d60c6b65a))


### Bug Fixes

* **editor:** avoid table duplication on row delete and keep diff widget selectable ([3484225](https://github.com/DawnSaint/velo/commit/3484225fa18a2229332314995d6fc06cdcd1b577))
* **editor:** fix fold placeholder caret flash on click and enter behavior ([c487931](https://github.com/DawnSaint/velo/commit/c487931bb8d09de925abb007a5fa95ab388f7115))
* **editor:** isolate deleted table columns in diff view and merge auto snapshots from disk ([8972cad](https://github.com/DawnSaint/velo/commit/8972cad5627819f7186c7bc6550e84941c145b28))


### Performance Improvements

* **mermaid:** replace mermaid.js renderer with pele ([e3f2790](https://github.com/DawnSaint/velo/commit/e3f2790a9589efbaae9ffd36ef8d6a2522f42a39))

## [0.7.13](https://github.com/DawnSaint/velo/compare/v0.7.12...v0.7.13) (2026-09-05)


### Features

* **build:** add portable AppImage for UOS V20 and fix CI type-check/knip ([5c991fa](https://github.com/DawnSaint/velo/commit/5c991faa7f4f89bf6adfab4a4f8c561caef098dd))
* **editor:** add mathBlockSyntax real-time conversion, mathBlockEnter command, and downgrade cursor clamping ([79828fc](https://github.com/DawnSaint/velo/commit/79828fc434992ae42469634537ddf844b7326894))
* **editor:** add per-category font selection with embedded fonts ([64858f8](https://github.com/DawnSaint/velo/commit/64858f89df9c378b2f23bc0347bfa7095944d948))
* **editor:** draw self-drawn caret at non-text positions ([4659e88](https://github.com/DawnSaint/velo/commit/4659e882ff819261fd8901a2e27f3f572de33420))
* **editor:** replace textarea math editing with pure PM nodes + strictMath plugin ([57187b9](https://github.com/DawnSaint/velo/commit/57187b983694f4014c11b2544b629a3332455a5b))
* **editor:** rework enter/shift-enter keymap chain and fix inline syntax word-adjacent matching ([481145d](https://github.com/DawnSaint/velo/commit/481145dced72a17edf211f9634e8f2ebeea163ce))
* **updater:** add auto update with background download and settings toggle ([258f8a6](https://github.com/DawnSaint/velo/commit/258f8a63b67293c62ebbdca50c9f0cc5d0436652))


### Bug Fixes

* **editor:** eliminate lazy-load decoration flicker and improve paste/outline UX ([29d9fd7](https://github.com/DawnSaint/velo/commit/29d9fd771be344f165df85918fa0663400549941))
* **editor:** optimize autosave version history and dirty state UX ([fe0f39e](https://github.com/DawnSaint/velo/commit/fe0f39e143eadf41482b77fe2c64ca6a738b77b4))
* **editor:** preserve blank lines in verbatim blocks and refine code-block rendering ([8c56173](https://github.com/DawnSaint/velo/commit/8c56173f1e797b1218de1b1919cf98f6d9d08140))
* **editor:** take over caret at fold placeholder and suppress ancestor-folded headers ([ccbf0cb](https://github.com/DawnSaint/velo/commit/ccbf0cb58f681eb45a730f0d73c26e6c6eb85e6e))
* **editor:** unify preprocessSource for mdast offset lookup ([82a8cef](https://github.com/DawnSaint/velo/commit/82a8cef9a0e0f9a348ff211a6f8f77a0ed0fcf22))

## [0.7.12](https://github.com/DawnSaint/velo/compare/v0.7.11...v0.7.12) (2026-08-23)


### Features

* **editor:** add webview zoom and rebind heading level shortcuts ([9c53725](https://github.com/DawnSaint/velo/commit/9c53725ed3d51a4e45ee6822396e9e8c26196a60))
* **editor:** add zoom support via Tauri set_webview_zoom ([e2ecbd9](https://github.com/DawnSaint/velo/commit/e2ecbd94a49f93603b47f3dbd0253414d652a9de))
* **editor:** implement Hot Exit with per-workspace draft recovery ([9389666](https://github.com/DawnSaint/velo/commit/93896662f9fa951ea459fab8a35257b4f33bdcfd))
* **versionHistory:** add Git history integration and diff semantics rework ([f0ad4cf](https://github.com/DawnSaint/velo/commit/f0ad4cfab4de21c56b1d2d7a0cd94918badf1475))
* **versionHistory:** add Git history integration, UI polish, and doc sync for v0.7.12 ([299c9b8](https://github.com/DawnSaint/velo/commit/299c9b8932e74c44501cd3397e4b50c42addc165))

## [0.7.11](https://github.com/DawnSaint/velo/compare/v0.7.10...v0.7.11) (2026-08-17)


### Features

* **editor:** unify shortcut display, improve command palette UX ([a696163](https://github.com/DawnSaint/velo/commit/a69616381d6e73d6ce3ff676b43acc3a1dc659b7))
* **tauri:** add gpu acceleration toggle, updater fix, and large doc loading fix ([51cfe52](https://github.com/DawnSaint/velo/commit/51cfe52db53df0d2d90fc8e7c24b4ae83c2419a1))
* **tauri:** switch update card source to RELEASE_NOTES.md, render as markdown, fix version check ([f8ea496](https://github.com/DawnSaint/velo/commit/f8ea4961e6b5a26630564c7637a05ed65c7aa9c6))


### Bug Fixes

* **sidebar:** fix updater UI overflow and disabled button style ([58de173](https://github.com/DawnSaint/velo/commit/58de173e265941977b2240608840114e79138f68))
* **tauri:** use direct signing mode for updater artifacts ([05029f2](https://github.com/DawnSaint/velo/commit/05029f2b621fc85facd52dcde0939d311a2403de))
* **updater:** update signing public key for auto-update ([d2915d5](https://github.com/DawnSaint/velo/commit/d2915d560250b0dee00d41d7a767effd4a7725b6))

## [0.7.10](https://github.com/DawnSaint/velo/compare/v0.7.9...v0.7.10) (2026-08-13)


### Features

* **editor:** add local version timeline with sidebar panel and inline diff view ([70c6481](https://github.com/DawnSaint/velo/commit/70c6481c89e24665136d2155b32fb9af9fed76f3))
* **editor:** add plugin order resolver and pre-push git hook ([f96c30f](https://github.com/DawnSaint/velo/commit/f96c30f161d9fbab04421cdba6bfab6a45d6f868))
* **tooling:** add dependency-cruiser for layered architecture enforcement ([61adc77](https://github.com/DawnSaint/velo/commit/61adc77cb026b16d3d68794eae2ef81e6b78dceb))
* **tooling:** add ESLint+Prettier, knip, custom lint scripts, and bench suite ([1f6ab56](https://github.com/DawnSaint/velo/commit/1f6ab56cd32c20576474c73a786666f5960ab0de))

## [0.7.9](https://github.com/DawnSaint/velo/compare/v0.7.8...v0.7.9) (2026-08-08)


### Features

* **editor:** add emoji shortcode support ([bf4490a](https://github.com/DawnSaint/velo/commit/bf4490a23bcf985dc132b476fb4f53fb1d1602ea))
* **editor:** add emoji source edit and auto-suggest plugins ([32fa253](https://github.com/DawnSaint/velo/commit/32fa25346c353a2c1fee8a0fffd498002ce8632d))
* **updater:** add auto-update via tauri-plugin-updater + GitHub Release ([2d244b9](https://github.com/DawnSaint/velo/commit/2d244b924625ed8e983a0839abd27d642ff478f3))

## [0.7.8](https://github.com/DawnSaint/velo/compare/v0.7.7...v0.7.8) (2026-08-06)


### Features

* **editor:** offload markdown parse to web worker and add viewport hint for large docs ([54d78f2](https://github.com/DawnSaint/velo/commit/54d78f26f49d7560070821cd0094dd2949942aa5))
* **sidebar:** add file tree virtual scrolling, file menu format entry, and wrap up v0.7.8 release docs ([01d404f](https://github.com/DawnSaint/velo/commit/01d404f2ef6bbd9e8bf8a6a68f6dc61d5d66968c))


### Performance Improvements

* **editor:** defer fromMarkdown for large docs with loading overlay (C3) ([b23ceee](https://github.com/DawnSaint/velo/commit/b23ceee9dc4649f7fb3ab50a11e11ae58f3df22d))
* **editor:** optimize large document open performance with pendingPmDoc and canonical skip ([5046881](https://github.com/DawnSaint/velo/commit/5046881482e351e4f05bc5cd26190a7ca42eae6d))
* **sidebar:** optimize file tree and sidebar drag performance ([0684977](https://github.com/DawnSaint/velo/commit/068497777095aa69d0c4b80d5366d673f0c2ced9))

## [0.7.7](https://github.com/DawnSaint/velo/compare/v0.7.6...v0.7.7) (2026-08-05)


### Features

* **editor:** add CJK letter spacing and auto-pair plugins ([6dc659b](https://github.com/DawnSaint/velo/commit/6dc659b08d2cc24a565794321286e3103f131114))
* **editor:** add CJK letter spacing decoration plugin (Phase 1) ([6dfac7a](https://github.com/DawnSaint/velo/commit/6dfac7a0a044a48332ce073ef0f26d7d213dbe46))
* **editor:** add CJK smart formatting library and manual trigger pipeline ([3b54e55](https://github.com/DawnSaint/velo/commit/3b54e5503a8623164256c6807f93028b9b63a5dc))
* **editor:** add input assist multi-select in settings ([928350a](https://github.com/DawnSaint/velo/commit/928350af0211005708e53387a89662850b2b8147))
* **editor:** file tree sticky headers, and UI refinements ([bb241ec](https://github.com/DawnSaint/velo/commit/bb241ec775fcc37a71f93e89bd5186f44b637a87))

## [0.7.6](https://github.com/DawnSaint/velo/compare/v0.7.5...v0.7.6) (2026-07-29)


### Features

* **editor:** add large document performance optimizations tier 1 ([a2d0d7b](https://github.com/DawnSaint/velo/commit/a2d0d7ba2b79cb9f3829576e4b8a636dbf4f2f98))
* **editor:** add viewport-aware decoration building (B1) ([76e3d50](https://github.com/DawnSaint/velo/commit/76e3d500b0d77f5dc0f65dd472410f585f4e71cf))
* **editor:** defer katex nodeview rendering to viewport (B3) ([de735a7](https://github.com/DawnSaint/velo/commit/de735a70f7877b335cd06eee2d5158781661c591))
* **notification:** add unified toast notification system ([30e473b](https://github.com/DawnSaint/velo/commit/30e473bf352148bcb325fbd7bbb7cae336daf5ee))


### Bug Fixes

* **tauri:** escape reserved keyword try and fix inner attribute placement ([c37955a](https://github.com/DawnSaint/velo/commit/c37955a436871c485e4f14a8d9480b7c7839be73))
* **tauri:** move macOS 26 ObjC exception handling to native helper to prevent startup crash ([1047f2c](https://github.com/DawnSaint/velo/commit/1047f2c6cc2e4783dc631131cee3c1186820ab64))
* **tauri:** remove macOS Finder Services integration ([8b16ad5](https://github.com/DawnSaint/velo/commit/8b16ad563560aa8db6aa462a1d9d2701e65798b1))
* **tauri:** use objc_exception crate directly for macOS 26 ObjC exception safety ([925428a](https://github.com/DawnSaint/velo/commit/925428ae9a8ae24bd92c2609300bc791c20e0665))


### Performance Improvements

* **editor:** add incremental DecorationSet updates for decoration plugins ([61134b0](https://github.com/DawnSaint/velo/commit/61134b04a1cd78b0b3b4e45785c3c38589f28b32))

## [0.7.5](https://github.com/DawnSaint/velo/compare/v0.7.4...v0.7.5) (2026-07-23)


### Features

* **editor:** add follow-system theme mode and fix macOS finder service crash ([361a85d](https://github.com/DawnSaint/velo/commit/361a85d9f7618ac32eb9f13f5f6c6b2986d4ea18))
* **settings:** add toggle for theme color affecting document content ([b14d522](https://github.com/DawnSaint/velo/commit/b14d5222fe630be8e20c26b9a063e4bf666f0e44))
* **settings:** unify dropdowns with VeloSelect, add theme swatches and no-theme option ([200f216](https://github.com/DawnSaint/velo/commit/200f216204276541bbfa78e9eb7dad0a4959242e))


### Bug Fixes

* **editor:** fix macOS build, settings Ctrl+F, and suppress browser shortcuts ([8befccb](https://github.com/DawnSaint/velo/commit/8befccb3af6ec06268d3b45bf3d57fb455bc3464))
* **editor:** fix startup flicker, tab restore order, and code block ancestor fold header ([2c558e6](https://github.com/DawnSaint/velo/commit/2c558e6c2031466979e6d3f8e240f9f757ee6d86))
* **editor:** preserve scroll position on tab switch ([7e854d2](https://github.com/DawnSaint/velo/commit/7e854d2f93c775b69672a8b942a1562b1955b602))

## [0.7.4](https://github.com/DawnSaint/velo/compare/v0.7.3...v0.7.4) (2026-07-22)


### Features

* **editor:** adapt macOS native window style and fix list backspace bug ([ca162ca](https://github.com/DawnSaint/velo/commit/ca162ca86bb334fc0aa53156de64c7fd4fa6e1a8))
* **editor:** add superscript `^x^` and subscript `~x~` syntax support ([6ab2447](https://github.com/DawnSaint/velo/commit/6ab2447e45ff32bf3d9f6273236e958ed05e45de))
* **editor:** parse standalone &lt;hr&gt; HTML as hr node and reveal file in tree on tab click ([adcf53e](https://github.com/DawnSaint/velo/commit/adcf53ed9c5315376433555f1b9d0ceb478a2007))
* **shell-integration:** implement "Open in Velo" folder context menu for macOS and Linux ([7a540ef](https://github.com/DawnSaint/velo/commit/7a540efe61b13e77d75cab8e1d62680a4f2a43b0))


### Bug Fixes

* **editor:** fix cjk punctuation breaking bold emphasis parsing and wrap up v0.7.4 ([843ff62](https://github.com/DawnSaint/velo/commit/843ff621abd5b76b49b192216ec164fbd1c4e875))

## [0.7.3](https://github.com/DawnSaint/velo/compare/v0.7.2...v0.7.3) (2026-07-20)


### Features

* **ci:** add macos x64 and appimage to release matrix ([67f35ed](https://github.com/DawnSaint/velo/commit/67f35edbe3e35d73605e5d32726e37691b6801e6))
* **settings:** add cross-group settings search and context-aware file menu ([9225725](https://github.com/DawnSaint/velo/commit/92257258d695c3b51210640617dad3dda6101c4a))
* **settings:** rebuild settings as full-page tab with extensible registry ([be8e3eb](https://github.com/DawnSaint/velo/commit/be8e3eb2b5c42e795a2ee7e0476326d07ec11503))
* **settings:** redesign settings as scrollable flow with outline navigation ([984eb4c](https://github.com/DawnSaint/velo/commit/984eb4cdebe3f5772ca79676fc35862decd3eb70))
* **settings:** redesign settings page tab bar and fix dark code styling ([96f318c](https://github.com/DawnSaint/velo/commit/96f318ce1067fbcbdb750863c7a5f6d6cf671cd5))
* **styles:** add floating overlay scrollbar for workspace panels ([a2dd77b](https://github.com/DawnSaint/velo/commit/a2dd77bf2c34cb6213cca6227e763f92356ea0b4))
* **topbar:** move file menu to top-bar logo slot and freeze tab width on close ([36caa1b](https://github.com/DawnSaint/velo/commit/36caa1b2736a3c1f543643cbf4435f26d7e2d487))
* **welcome:** inline WelcomeDialog on empty page and fix code block theme switching black screen ([90bc86f](https://github.com/DawnSaint/velo/commit/90bc86f95803a2c8f994c32e745ba8fe6c870805))

## [0.7.2](https://github.com/DawnSaint/velo/compare/v0.7.1...v0.7.2) (2026-07-17)


### Features

* **editor:** adapt HTML img tags as native image nodes ([adebd65](https://github.com/DawnSaint/velo/commit/adebd65eaaedd33efd41d0d65a66aa9c8ca2b51b))
* **editor:** add inline HTML click-to-expand source edit ([fafbfe8](https://github.com/DawnSaint/velo/commit/fafbfe8a1c2ff8924ddfe6af9f43f312d9ea72b3))
* **editor:** add underline mark with ctrl-u shortcut ([3c923e5](https://github.com/DawnSaint/velo/commit/3c923e57755f90e621eede5cbed3cded4ed806a9))
* **editor:** fold placeholder as real node + 0.7.2 docs wrap-up ([593f88b](https://github.com/DawnSaint/velo/commit/593f88bdca7d985779f99e1991cf09bac3123159))


### Bug Fixes

* **editor:** cast handleClickOn event to MouseEvent in fold test ([daf048c](https://github.com/DawnSaint/velo/commit/daf048cfc6428b17ff683ba3a58885cf5f436dad))
* **editor:** use code_block replacement for html_block source edit ([58a0a3e](https://github.com/DawnSaint/velo/commit/58a0a3eb63c70aad90077af21a5c91c22b29e980))

## [0.7.1](https://github.com/DawnSaint/velo/compare/v0.7.0...v0.7.1) (2026-07-17)


### Features

* **editor:** add table drag-to-resize, overflow fix and modern styling ([6f7e515](https://github.com/DawnSaint/velo/commit/6f7e5157381eeb40760d81ff5c2bb07b9fe9d4c0))
* **editor:** add table operations via shortcuts, context menu and column-resize cursor ([2d4d08c](https://github.com/DawnSaint/velo/commit/2d4d08cc4422aaad517f301f71898962014facbf))
* **editor:** add table pick handles, cell input guard, and fix sidebar layout ([49f13d6](https://github.com/DawnSaint/velo/commit/49f13d6a47eac37fdcdf750981ac27e5fde07e1f))
* **editor:** CellSelection batch operations and header-aware table editing ([64abc0b](https://github.com/DawnSaint/velo/commit/64abc0bf03b17c77d1fba7686b650b6cdbe81e0e))
* **editor:** table cell tab/enter navigation and pick-handle drag-select ([eed5787](https://github.com/DawnSaint/velo/commit/eed57872bbbdc88d34a97e9dfbedce61d58630e2))
* **editor:** table clipboard block-semantics, image-table detection, and 0.7.1 docs wrap-up ([9767d03](https://github.com/DawnSaint/velo/commit/9767d037291c844b892afb85fb1116e66ca1d5c2))
* **editor:** table editing — move/select/undo-cursor/insert-dots/context-menu shortcuts ([1e3950b](https://github.com/DawnSaint/velo/commit/1e3950b96769e0121fce5d09c88e032bc028007a))

## [0.7.0](https://github.com/DawnSaint/velo/compare/v0.6.7...v0.7.0) (2026-07-11)


### ⚠ BREAKING CHANGES

* **tauri:** installer format changes from MSI to NSIS; installation path moves from Program Files to LocalAppData; .md default handler is no longer set unconditionally (opt-in via checkbox). Existing MSI installation is not auto-uninstalled.

### Features

* **tauri:** per-user NSIS installer with opt-in shell integration + runtime controls ([105fa62](https://github.com/DawnSaint/velo/commit/105fa627bb8da333acedbb51fb886f33f378e9e6))
* **tauri:** switch windows installer from MSI to NSIS with per-user only and optional shell integration ([1f48877](https://github.com/DawnSaint/velo/commit/1f4887761d80189fa5b2f6c16290ab3364780f7d))


### Bug Fixes

* **editor:** animate code-block fold chevron on toggle ([dc0f674](https://github.com/DawnSaint/velo/commit/dc0f67455837a31d8853ae423d2be3271d6246e3))

## [0.6.7](https://github.com/DawnSaint/velo/compare/v0.6.6...v0.6.7) (2026-07-10)


### Features

* **editor:** add YAML front matter support with Typora-style NodeView ([3a9fc18](https://github.com/DawnSaint/velo/commit/3a9fc18d7f51dde1dad8f4cc4a4b7ed83dd7124b))
* **editor:** add YAML syntax highlighting for frontmatter and baseline lang curation ([de569bc](https://github.com/DawnSaint/velo/commit/de569bc81c3fdd8f0386fc94f23b6eb7b5e594d7))
* **editor:** frontmatter block collapsible ([299484b](https://github.com/DawnSaint/velo/commit/299484b8239a862308d03a343796ebb45fafc9f3))
* **editor:** TOML frontmatter support with YAML/TOML format switch ([74ea516](https://github.com/DawnSaint/velo/commit/74ea51659332a782714c01783e12f25d17007dc5))


### Bug Fixes

* **editor:** fix TOC not folding and delete button issues ([20456ec](https://github.com/DawnSaint/velo/commit/20456ec8dbcb2ac86410e62e65940d1154c66447))
* **editor:** resolve frontmatter premature-parse, empty-doc canonical, and release-please version sync ([313c738](https://github.com/DawnSaint/velo/commit/313c7382a6e4972de207cb71535a5f40c2c0c2b7))


### Documentation

* **claude:** split writing rules into per-doc 维护规范 and keep update conditions in CLAUDE.md ([b2ce72b](https://github.com/DawnSaint/velo/commit/b2ce72bc3e332d96eb5bc5b275e72b8b584302e3))

## [0.6.6](https://github.com/DawnSaint/velo/compare/v0.6.5...v0.6.6) (2026-07-09)


### Added

* **editor:** make hr selectable and deletable ([8d181e8](https://github.com/DawnSaint/velo/commit/8d181e8589a41ab3ed8693cae4175b4a41fe43cb))
* **editor:** unify atom node selection sync with shared selectionSync module ([be66849](https://github.com/DawnSaint/velo/commit/be66849cd669baaad64ba301e80db51863b6ce6d))


### Fixed

* **editor:** sample saveAs, mermaid header/fold/expand, line numbers + adjacent DOM order ([#3](https://github.com/DawnSaint/velo/issues/3)) ([e78939c](https://github.com/DawnSaint/velo/commit/e78939c97da388579e9c5bf44de4f5e0791d6fb9))


### Changed

* **release:** force patch version for next release ([23f70ef](https://github.com/DawnSaint/velo/commit/23f70ef5983f176b681632690cfffd2adf0bbdd3))
