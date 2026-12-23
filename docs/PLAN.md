# Build plan

| Step | Work | Done when |
| --- | --- | --- |
| 1 | `jbig2-encoder` | pdf.js, PDFium and libtiff read back the exact pixels; within 10% of jbig2enc in size |
| 2 | `scanclean` | Text of darkened test pages reads as well as the clean page; one 12-megapixel photo within 2 seconds on a laptop |
| 3 | `pdfslim` | On the public test PDFs: no text lost, pages look the same, at least as small as our earlier engine |
| 4 | Demo page, guides, API docs, CI | A person can try all three in a browser without installing anything |
| 5 | Checks | All tests in three browsers, packed files work in an empty app, no private code or secrets |
| 6 | Publish 0.1.0 | Only after the owner's yes |
| 7 | Use the packages in our own site | Old code removed, tools tested end to end |

Steps 1, 2 and 3 run side by side. `pdfslim` starts with JPEG and Flate and adds JBIG2 when step 1 is ready.
Type checks, lint, format and build run once at the end of a step.
