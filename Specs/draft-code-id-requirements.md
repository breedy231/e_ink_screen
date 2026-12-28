# Draft: should `requirements.txt` be part of the code id

## The question

`deploy-to-pi.sh` copies `server/requirements.txt`, but `server/code-id.js`
does not hash it, so a change to Python packages alone keeps the same id and
`check-deploy.js` says the Pi is current. Add it to the hash?

## Recommendation

Yes, a few lines plus a test. Note that a matching id still would not mean the
packages are installed: the deploy script never installs them (see
`draft-deploy-rollback-and-tests.md`).
