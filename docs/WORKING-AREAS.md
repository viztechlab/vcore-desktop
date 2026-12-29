# Working Areas on desktop

Open **Settings → Working Areas**. The card shows the first floor, the number of floors and the number of seats. Choose **New working area** or use the buttons on the card to edit, duplicate or delete. Give a name and a unique code when saving. Templates are stored in SQLite on this computer and can be exported as JSON. Creating a template does not yet create a shared space in AI Studio.

## Designing floors

- In **Canvas Studio**, choose the number of desks, the floor plan and the theme. Use **Edit zones** to adjust the walkway, work, break and team work lanes. Open **Seats** to place an assistant or a user and to set the behaviour per seat.
- Choose **AI Assist** to change the floor plan through the desktop backend AI. Describe the space requirements and the number of seats. For image references, choose a model with vision support. The request together with the attached references is sent to the selected provider. Review the result, check the paths to the desks and use Undo if necessary. **Apply design** changes the editor draft. Use **Save** or **Update** to save. The design conversation is only available during the editor session.
- In **Custom Layout**, set the size and then open **Layers → Add sprite sheets**. Choose one or more PNG or WebP files whose width and height are multiples of 32 pixels. Select a sheet in an existing layer or click **+ Add Layer**. Use **Paint Layers** to draw. Complete the work zones and then choose **Preview & Save → Use This Layout** and save the area. Additional images are stored inside the layout and are included on export. In the **Custom sprites** list, each sheet can be renamed through the name field, re-uploaded through **Re-upload** (the name and layer references are kept), or deleted through **Delete** (layers using that sheet are reverted to `rooms` and their tiles are cleared; the change can be Undone).

## Multi-floor buildings

Save single-floor areas with the same type and at least one desk per floor. Create a new area, choose **Multi-floor**, choose a source for each floor, set their order and choose **Apply floors**. A single design may be used more than once. Each floor uses a copy of the design. Changes to the source area do not automatically change existing buildings. The editor limits follow Cowork web, up to 10 floors and a total of 100 desks.

## Verification

From the desktop root, run node ui/tests/workingAreas.test.cjs to check sprite export and import, building capacity, free-form design and undo. The Rust working_areas tests check storage, rollback and deletion using a temporary database.
