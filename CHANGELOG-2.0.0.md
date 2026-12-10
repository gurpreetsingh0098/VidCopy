# VidCopy 2.0.0

## Brand and product migration

- Restored the VidCopy product name across the Chrome extension manifest, popup, runtime logs, CSS classes, global namespaces, package metadata and documentation.
- Replaced the previous extension icon with the original VidCopy icon set from the supplied VidCopy 1.7.1 archive.
- Carried forward the 0.8.1 region-first workflow: the user selects a visible rectangle, only that crop is passed to local OCR, and the recognized result is copied to the clipboard.
- Kept the tightened HTTP/HTTPS host permissions and the versioned content-script reinjection/cleanup lifecycle.
- Set the extension version to 2.0.0 to distinguish the region-first product direction from the prior VidCopy 1.7.1 overlay workflow.
