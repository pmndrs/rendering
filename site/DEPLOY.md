# Getting sponza.dev online

The code deploys from git through GitHub Pages. The lit building (24 MB of baked model, textures and lightmaps) is too big and too changeable for git, so it lives in a Cloudflare R2 bucket and the site reads it from there.

```
git (main)  ->  GitHub Actions  ->  GitHub Pages   sponza.dev            the walk, at the root
                                                   sponza.dev/sponza/    the demo
                                                   sponza.dev/library/   the library
this laptop ->  upload script   ->  Cloudflare R2  assets.sponza.dev/lit/v1/   the lit building
```

Everything on the code side is already in the branch. The steps below are the parts that need your accounts. Run commands from the repo root.

## Where it stands (19 December 2026)

Part 1 is done, on the bucket's `r2.dev` address for now:

- Bucket `sponza` in the Poimandres account, public address on, CORS applied, `v1` uploaded.
- The building is at `https://pub-9cef25fd2b484444a84f4b1a76befcaf.r2.dev/lit/v1`. Use that as `LIT_URL` until the custom domain exists.
- Still to do in Part 1: the custom domain `assets.sponza.dev`, once sponza.dev's DNS has moved to Cloudflare. Then change `LIT_URL` to it and re-run the site build. No re-upload is needed; both addresses serve the same bucket.

Part 3 is all still to do.

## Part 1: the bucket (about 15 minutes)

1. **Turn on R2.** Go to [dash.cloudflare.com](https://dash.cloudflare.com), pick the account, then **R2 Object Storage** in the sidebar. The first time, it asks for a payment card. The free tier is 10 GB stored, and downloads are never charged, so this should cost nothing.

2. **Log wrangler in.** This opens a browser to approve:

   ```powershell
   npx wrangler@4 login
   ```

3. **Make the bucket.** The name `sponza` is used in the rest of this page; change it everywhere if you pick another.

   ```powershell
   npx wrangler@4 r2 bucket create sponza
   ```

4. **Give it a public address.** Pick one:

   - **Quick, for a first test:** turn on the bucket's `r2.dev` address. Cloudflare rate-limits it, so it is not for launch.

     ```powershell
     npx wrangler@4 r2 bucket dev-url enable sponza
     ```

     It prints an address like `https://pub-xxxxxxxx.r2.dev`.

   - **For launch:** a custom domain, `assets.sponza.dev`. This only works if sponza.dev's DNS is on Cloudflare (the domain is added to the account as a site and the registrar's nameservers point at Cloudflare). Then in the dashboard: **R2 Object Storage → sponza → Settings → Custom Domains → Add**, and enter `assets.sponza.dev`. Cloudflare makes the DNS record itself.

5. **Allow the site to read it.** The allowed sites are listed in `atrium/tools/cors.json` (sponza.dev, pmndrs.github.io and the local dev server). Edit that file first if the site will live somewhere else.

   ```powershell
   npx wrangler@4 r2 bucket cors set sponza --file atrium/tools/cors.json
   ```

6. **Upload the building.** This sends the 81 files in `atrium/public/lit` to `lit/v1/` in the bucket. It takes a few minutes.

   ```powershell
   node atrium/tools/upload.mjs sponza v1
   ```

   Add `--dry` to see the commands without sending anything. If `atrium/public/lit` is missing on the machine, run `pnpm --filter @pmndrs/sponza-atrium building` first; that needs the bake in `sponza/dist/light`.

7. **Check it.** Open this in a browser, with your bucket's address. It should show a small JSON file:

   ```
   https://assets.sponza.dev/lit/v1/light.json
   ```

   The walk's address for the building, used below as `LIT_URL`, is everything up to and including `/lit/v1`.

## Part 2: try it locally against the bucket (optional, 2 minutes)

This proves the bucket and CORS work before anything is public. Stop the dev server if it is running, then:

```powershell
$env:VITE_LIT_URL = 'https://assets.sponza.dev/lit/v1'; pnpm --filter @pmndrs/sponza-atrium dev
```

Open http://localhost:5370. The Network tab should show `sponza-lit.gltf` coming from the bucket. If the door never opens and the console says "blocked by CORS policy", step 5 did not take, or the address in `cors.json` is wrong.

## Part 3: the site (about 15 minutes, plus DNS waiting)

8. **Tell the build where the building is.** On GitHub: **pmndrs/rendering → Settings → Secrets and variables → Actions → Variables tab → New repository variable**.

   - Name: `LIT_URL`
   - Value: `https://assets.sponza.dev/lit/v1` (or the `r2.dev` address, with `/lit/v1` on the end)

   Until this is set, the workflow builds the walk but leaves it out, and the front page keeps sending people to the demo as it does today.

9. **Merge the branch.** Open a pull request from `claude/sponza-dev-website-ae901b` to `main` and merge it. The workflow in `.github/workflows/pages.yml` then builds the demo, the walk and the library and publishes them. Without a custom domain the walk is at `https://pmndrs.github.io/rendering/`.

10. **Point sponza.dev at GitHub.** At whoever runs sponza.dev's DNS, add these for the bare domain:

    | Type | Name | Value |
    | --- | --- | --- |
    | A | `@` | `185.199.108.153` |
    | A | `@` | `185.199.109.153` |
    | A | `@` | `185.199.110.153` |
    | A | `@` | `185.199.111.153` |
    | CNAME | `www` | `pmndrs.github.io` |

    If the DNS is on Cloudflare, set these to **DNS only** (grey cloud), at least until GitHub has issued its certificate. `shadow.sponza.dev` is a separate record and is not touched by any of this.

11. **Set the domain on the repo.** **pmndrs/rendering → Settings → Pages → Custom domain**, enter `sponza.dev`, save, and wait for the DNS check to pass. Then tick **Enforce HTTPS**. `.dev` domains only work over HTTPS, so the site will not load until the certificate is issued; that can take up to an hour.

12. **Open https://sponza.dev** on the laptop, then on a phone.

## Things to know before you start

- **The demo's address moves.** A repo has one Pages site. Once the custom domain is set, `https://pmndrs.github.io/rendering/sponza/` becomes `https://sponza.dev/sponza/`. GitHub redirects the old address. If you would rather keep the demo where it is, the walk needs a repo of its own; say so and the workflow can be split.
- **You need admin on pmndrs/rendering** for steps 8 and 11.
- **Verifying the domain** for the pmndrs organisation (**Organisation settings → Pages → Add a domain**) stops anyone else claiming sponza.dev on GitHub. Worth doing, not required.

## After a new bake

Never overwrite a version: the files are cached for a year.

```powershell
pnpm --filter @pmndrs/sponza-atrium building
```

```powershell
node atrium/tools/upload.mjs sponza v2
```

Then change the `LIT_URL` variable to end in `/lit/v2` and re-run the **Site** workflow from the Actions tab. Old versions can be deleted from the bucket once the new site is live.

## What was checked, and what was not

- Checked: the walk builds with `VITE_LIT_URL` set and the address ends up in the bundle; the library builds; the upload script's dry run lists all 81 files (23.85 MB); the wrangler commands and flags above exist in wrangler 4.
- Not checked: a real upload, the CORS file against a real bucket, the walk loading from another origin in a browser, and the changed workflow running on GitHub. Nothing here has been run against your Cloudflare or GitHub accounts.
