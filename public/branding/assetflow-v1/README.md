# AssetFlow brand assets — v1

**Name:** AssetFlow  
**Tagline:** Keep assets moving. Keep work organised.  
**Feel:** Modern, professional, calm and dependable.

The mark combines an organised asset box with a forward arrow. It represents asset tracking, handouts, returns and movement without tying the identity to a specific organisation or facility.

## Files and placement

| File | Recommended use |
| --- | --- |
| `assetflow-logo-light.png` | Transparent horizontal logo for light surfaces: sidebar header, About page and documents. |
| `assetflow-logo-dark-panel.png` | Off-white/mint horizontal logo on an intentionally opaque charcoal panel; About/branding area or a matching dark surface. |
| `assetflow-app-icon.png` | Square app icon with transparent corners and a charcoal tile; launcher, shortcuts, About page and collapsed navigation. |
| `assetflow-app-icon.ico` | Windows icon containing 16, 24, 32, 48, 64, 128 and 256 px representations. |
| `assetflow-brand-banner.png` | Documentation cover, presentation or promotional header; includes the exact tagline. |
| `assetflow-empty-inventory.png` | Transparent illustration for an inventory with no records; display at roughly 120–180 px. |
| `manifest.json` | Dimensions, transparency, SHA-256 hashes, original source paths and encoding information. |

These are PNG raster masters, not editable vector files. The PNGs retain the generated artwork and alpha channels; the ICO is downscaled from the app icon. Colour variation in the generated artwork is intentional to retain the selected images; use the exact CSS tokens in `docs/BRAND_GUIDELINES.md` for interface components.

## Usage rules

- Use **AssetFlow**, capital A and F. Do not append OS.
- Keep the exact tagline, including British spelling: **Keep assets moving. Keep work organised.**
- Preserve aspect ratios, and keep modest space around the logo. Do not stretch, crop, add shadows or recolour the supplied artwork.
- Use the light logo on white or pale neutral backgrounds. The dark panel includes its own background; it is not a transparent wordmark.
- Use the icon at small sizes instead of shrinking the full wordmark. Verify appearance at the Windows display scales supported by the app.
- Keep the banner for brand communication; retain useful screen space on operational pages.
- Show the empty illustration only when inventory is empty. Pair it with a short useful message and the existing Add item and Import actions. Keep the actions visible and accessible.
- For meaningful images use concise alternative text such as “AssetFlow”. For purely decorative illustrations next to equivalent text use empty alternative text.
- Apply the identity in the existing UI without removing controls or changing their behavior. The redesign may reposition buttons.

## Palette and typography

Use charcoal `#121613`, near-white `#F2F5F3`, interface green `#08872B`, bright brand green `#0FBF3E` and mint `#8CF2A6`. Follow the semantic light/dark colour roles in the project brand guidelines. Locally bundled Mona Sans is preferred for interface text, with Segoe UI as the Windows fallback. The generated wordmark is artwork, not a font file.

## Generation and verification

Packaged copies live in `public/branding/assetflow-v1/`.

The files are prepared for the next UI redesign step. Application wiring, installer icon replacement and deployment are not performed by this asset package. PNG readability, actual transparency, ICO sizes and ZIP integrity are checked during packaging.

