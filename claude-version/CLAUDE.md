# Set up Benefits workspace

`benefits-workspace.html` is a complete, finished web app in one file of about 4 MB. The person wants it as an artifact in their own Claude account. They may not be technical, so use plain words.

Do not open, rewrite, shorten, restyle or retype the file. Publish it from disk, byte for byte. If your tools can't publish a file from disk, say so and stop.

## New copy

1. Publish `benefits-workspace.html` as a new artifact, as its `index.html`. Title: Benefits workspace. Icon: folder. Leave it private.
2. Declare exactly these capabilities. The app can't save or ask Claude without them:

   ```json
   {"assets":{}, "db":{}, "downloads":{}, "sample":{"images":true}, "user":{"scopes":["profile"]}}
   ```

   If your tool takes capabilities in the same call as the file, pass them there. This version was tested on runtime contract 0.2.111.
3. Read the declaration back and check that all five are there.
4. Give the person the link. Ask them to add a client and reload the page to confirm that it saves. Tell them that sharing the artifact also shares the data in it.

## Update a copy they already have

1. Use the link they give you. Never create a new artifact for an update: their data belongs to the old one and would not move.
2. Check that the artifact is theirs and is a copy of Benefits workspace. If they changed its code themselves, say that updating replaces those changes, and ask before going on.
3. Publish this file over the current version and keep the same five capabilities. Don't write to or delete anything in the database.
4. Ask them to open it and check that their clients are still there.
