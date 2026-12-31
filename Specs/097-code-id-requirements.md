# 97: a change to requirements.txt changes the code id

## Goal

`deploy-to-pi.sh` copies `server/requirements.txt`, but `server/code-id.js` does not hash it. A change to the Python packages
alone keeps the same id, so `check-deploy.js` says the Pi is current when it is not.

## Scope

- `isTopLevelCodeFile` in `server/code-id.js`: also true for the name `requirements.txt`. Not `requirements-dev.txt`, and
  no other `.txt` file.
- Update the "Hashed:" comment at the top of the file.
- Out: installing packages, `deploy-to-pi.sh`. A matching id still does not mean the packages are installed; say so in the
  same comment.

## Tests (`server/code-id.test.js`)

- Changing the content of a top-level `requirements.txt` changes the id (fails today).
- Adding or changing `requirements-dev.txt` or `notes.txt` does not.
- A `requirements.txt` in a subfolder outside `layouts/` and `fixtures/` does not.

## Done when

The check list in `NIGHT_SHIFT.md` passes.
