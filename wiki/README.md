# Wiki source

These Markdown files are the source for the GitHub wiki at
<https://github.com/martinsuii/strictly/wiki>.

GitHub wikis are a **separate git repository** (`<repo>.wiki.git`), so they are
not published by pushing this directory to `main`. To publish:

```bash
# one-time clone of the wiki repo
git clone https://github.com/martinsuii/strictly.wiki.git /tmp/strictly-wiki
cp wiki/*.md /tmp/strictly-wiki/
cd /tmp/strictly-wiki
git add .
git commit -m "docs: sync wiki from main"
git push
```

Notes:

- `_Sidebar.md` and `_Footer.md` are special GitHub wiki pages and are rendered on
  every page.
- Page links are extensionless (`[Core Engine](Core-Engine)`), matching GitHub
  wiki URL slugs.
- If the wiki repo does not exist yet, open the **Wiki** tab on GitHub and create
  the first page once; the wiki repo is then created automatically.
- CI can sync this folder on every push to `main` if you prefer automation:

```yaml
- run: git clone https://x-access-token:${{ secrets.GITHUB_TOKEN }}@github.com/martinsuii/strictly.wiki.git wiki-repo
- run: cp wiki/*.md wiki-repo/ && cd wiki-repo && git add -A && git commit -m "docs: sync wiki" && git push
```
