---
"@nuagrid/grid": patch
---

The value in an editor open on a draft is now saved with it, and a draft
that is saving takes edits. Before, clicking another row while typing in a
draft started the save first, then the editor's commit wrote into the saving
draft and threw: the error reached React, and the typed value was not saved.
Delete, typing or Enter on a saving draft threw the same way, and a paste
over one stopped part-way and dropped every data-row change in the paste.

- Leaving a draft, or `level.drafts.commit`, first commits an editor open on
  that draft with the value it last reported through `setValue`. A draft
  whose only value was in the editor is saved too.
- An edit, Delete or paste on a saving draft is sent to the saved row once
  its insert is answered.
