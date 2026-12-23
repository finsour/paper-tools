# Security

## Reporting a problem

Please report it privately through GitHub: open the "Security" tab of this repository and choose "Report a
vulnerability" (a GitHub security advisory). Do not open a public issue, and do not attach private documents. A small
made-up file that shows the problem is best.

## What the libraries do with files

Files are processed locally, in the page, a worker or your own Node process. The libraries make no network requests
and send no data anywhere.

Input can come from strangers. Damaged or hostile input should end in a typed error. A crash, a hang or memory use far
above the documented limits is a problem worth reporting.
