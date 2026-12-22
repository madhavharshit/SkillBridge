# AR target and free deployment

The AR page uses MindAR + A-Frame and demonstrates a browser-based camera overlay. It starts with the public MindAR sample target so you can test quickly. For your manufacturing-station marker:

1. Make or choose a high-detail printed image for the station (not a plain QR code; image tracking works best with visual features).
2. Open the official [MindAR Image Targets Compiler](https://hiukim.github.io/mind-ar-js-doc/tools/compile/).
3. Upload your JPG/PNG, click **Start**, wait until compilation finishes, then download `targets.mind`.
4. Put `targets.mind` (or a descriptive `<StationName>.mind` filename using only letters, numbers, dots, underscores, or hyphens) in the `ar/` folder.
5. In the dashboard under **SOP review → AR station target settings**, select the `.mind` target file and enter a station name, marker placement hint, and camera fallback note, then save and approve the procedure. (`DrillMachine.mind` remains the default target.)
6. Test the AR page on a phone over **HTTPS** or localhost. Mobile browsers generally require a secure context for camera access. Do not test by opening the HTML directly as a `file://` URL.

## Usability and fallback

- Production links pass `title`, `step`, `warning`, `stepNum`, `totalSteps`, `targetName`, `targetSrc`, `hint`, and `fallback` in the URL fragment (`#...`) so instruction text stays out of HTTP logs; legacy query links (`?...`) remain supported.
- Long English or Japanese instructions can be expanded directly in the HUD.
- If camera permissions are denied, HTTPS is unavailable, or marker tracking is lost, learners can switch to **Step-card view** (camera-free high-contrast guidance) or return to the training screen. Marker detection never marks a step complete.

## Free hosting option

Deploy the static `ar/` directory to GitHub Pages or Vercel (free tiers; check the provider's current limits). Use the hosted HTTPS AR URL in `mobile/.env` as `EXPO_PUBLIC_AR_URL`. The phone app passes the approved procedure title, step and warning as URL parameters. The AR page is a demonstrator—not a certified industrial safety system.
