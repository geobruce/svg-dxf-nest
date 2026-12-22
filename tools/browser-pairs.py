"""Run from the repo root with Python Playwright and its Chromium installed.

python tools/browser-pairs.py debug/nine-sheets-paired.zip 10
"""
import io
import json
from pathlib import Path
import subprocess
import sys
from urllib.parse import urlparse
import zipfile

from playwright.sync_api import sync_playwright, TimeoutError as BrowserTimeout


def input_archive(path):
    stream = io.BytesIO()
    with zipfile.ZipFile(path) as src, zipfile.ZipFile(stream, "w") as out:
        for name in src.namelist():
            if name.startswith("sources/") or name == "debug.json":
                out.writestr(name, src.read(name))
    return stream.getvalue()


def trial(chromium, archive, target):
    root = Path.cwd()

    def local(route):
        url = urlparse(route.request.url)
        name = url.path.strip("/") or "index.html"
        path = (root / name).resolve()
        if url.netloc != "localhost":
            route.abort()
        elif name == "input.zip":
            route.fulfill(body=archive, content_type="application/zip")
        elif (name == "index.html" or name.startswith(("js/", "lib/", "css/"))) and path.is_relative_to(root) and path.is_file():
            route.fulfill(path=path)
        else:
            route.abort()

    browser = chromium.launch(headless=True)
    try:
        page = browser.new_page()
        page.route("**/*", local)
        page.goto("http://localhost/?package=input.zip")
        page.wait_for_function("window.NestApp?.items().length && !NestApp.best")
        page.wait_for_timeout(900)
        page.evaluate("""() => {
          const app = NestApp;
          Object.assign(app.settings, {workers:1, geometrySeed:true, preRotate:true,
            sets:false, largestFirst:false, seedDrawn:false});
          window.started = performance.now();
          app.start();
        }""")
        try:
            page.wait_for_function("""n => NestApp.run && NestApp.best?.layout.sheets.length <= n &&
              !NestApp.best.layout.unplaced.length""", arg=target, timeout=20000)
        except BrowserTimeout:
            pass
        return page.evaluate("""() => ({
          ms:performance.now()-window.started, layout:NestApp.best?.layout
        })""")
    finally:
        browser.close()


def main():
    source = sys.argv[1]
    count = int(sys.argv[2]) if len(sys.argv) > 2 else 10
    target = int(sys.argv[3]) if len(sys.argv) > 3 else 9
    archive = input_archive(source)
    hits = 0
    with sync_playwright() as pw:
        for i in range(count):
            result = trial(pw.chromium, archive, target)
            # Check against the original job, independently of the reimport.
            check = subprocess.run(["node", "-e", """
              const fs = require('node:fs'), Zip = require('./js/zip');
              const Bench = require('./tools/sparrow-bench');
              const {layout} = JSON.parse(fs.readFileSync(0,'utf8'));
              Zip.read(fs.readFileSync(process.argv[1])).then(files=>{
                const job = JSON.parse(new TextDecoder().decode(files.find(f=>f.name==='job.json').data));
                job.cfg.preRotate = true;
                job.cfg.sets = false;
                const core = require('./js/nest-core').create(job);
                if (!layout || layout.unplaced.length || !Bench.validate(job,layout,0).ok ||
                    !core.adoptLayout(layout.sheets.map(s=>({si:s.si,placements:s.placements.map(p=>
                      ({...p,x:p.xi,y:p.yi}))})),[],job.queue)) process.exitCode = 1;
              });
            """, source], input=json.dumps(result), text=True)
            sheets = len((result.get("layout") or {}).get("sheets", []))
            hit = check.returncode == 0 and 0 < sheets <= target and result["ms"] < 20000
            hits += int(hit)
            print(i + 1, round(result["ms"]), "ms", sheets, "sheets", "pass" if hit else "miss", flush=True)
    print(f"{hits}/{count} passed")
    if hits < count * 0.8:
        sys.exit(1)


if __name__ == "__main__":
    main()
