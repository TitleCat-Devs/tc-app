# Release Panther for Chrome

Publish to the existing [Panther for Chrome item](https://chromewebstore.google.com/detail/panther-for-chrome/fagdgglfedokjbnelppbaeomoiohiedg).
The Chrome Web Store distributes the extension. Desktop releases publish separately.

From the release revision, use a four-part version greater than the current Store version.

```sh
python3 scripts/panther/chrome-store.py status
python3 scripts/panther/chrome-store.py package <version> <output.zip>
python3 scripts/panther/chrome-store.py publish <output.zip>
```

The status and publish commands use the linked TitleCat publisher service account through
`gcloud` impersonation. If your Google account lacks that access, use **Package → Upload New Package**
in the Chrome Web Store Developer Dashboard and submit for review. Keep the existing visibility.

Check the published version after Google finishes its review. In the Work profile, verify installation,
TitleCat sign-in, project discovery and an Add to thread action with a disposable draft.
