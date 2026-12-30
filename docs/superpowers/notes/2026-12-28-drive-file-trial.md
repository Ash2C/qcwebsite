# What Google Drive allows with file-only access

Tried on 2026-12-29 on the Traxo account, with `scripts/monsoon/drive-spike.mjs` and the permission `drive.file` only.

| Check | Result |
|---|---|
| 1. The app can create `Monsoon` and `Ready to send` inside it | Yes |
| 2. A file dragged into that folder on the Drive website is invisible to the app | Yes, invisible |
| 3. A file uploaded with the Picker into the folder is visible and downloadable | Yes, 10 MB in 3.7 s |
| 4. A file picked from elsewhere in the Drive can be read and copied into the folder | Not proven |
| 5. A 10 MB file goes from Drive into a Gmail draft | Not tried yet: this sign-in has no Gmail permission; try it in the Traxo trial |
| 6. The same file is still readable after the access token is refreshed | Yes, 2 of 2 |

Check 4: the pick and the copy worked (10 MB in 16 s), but the picked file had exactly the size of the file uploaded in check 3, so it was most likely one the app could already see. Vincent chose to skip the repeat. If picking an existing file fails in real use, adding files from the computer still works.

Decided: computer uploads go straight to Drive through the Picker; `MAX_DRIVE_FILE` stays 10 MB until check 5 is done.

Before release: the Google app must be "In production"; in Testing mode a connection ends after 7 days.
