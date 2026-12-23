# Pages from web-platform-tests

Copied unchanged from https://github.com/web-platform-tests/wpt at commit 33f7cded7f426a8642d80a2c8da104938f928989 (22 December 2026), at the same paths as there. They are under the 3-Clause BSD License in [LICENSE.md](LICENSE.md), copyright web-platform-tests contributors. The rest of Rove is under its own licence.

`tests/extension/names.spec.ts` opens them to compare what Rove says about each control with Chrome's accessibility tree. Their test scripts (`/resources`, `/wai-aria/scripts`) are not here and do not run. These 13 are the ones that show a kind of difference the others do not. To read all of `accname` and `html-aam`:

    git clone --depth 1 --filter=blob:none --sparse https://github.com/web-platform-tests/wpt.git /tmp/wpt
    git -C /tmp/wpt sparse-checkout set accname html-aam
    WPT=/tmp/wpt npx playwright test names.spec
