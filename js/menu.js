// Comfy Studio — mục "Comfy Studio" / "Auto Task" trong menu ComfyUI (mở ở tab mới).
// File do notebook ComfyUI Colab (Cell 2b) ghi ra; sửa trong notebook.
import { app } from "../../scripts/app.js";

const open = (path) => () => window.open(new URL(path, location.href).href, "_blank");

app.registerExtension({
  name: "ComfyStudio.Menu",
  commands: [
    { id: "ComfyStudio.open", label: "Mở Comfy Studio", icon: "pi pi-images", function: open("studio") },
    { id: "ComfyStudio.autotask", label: "Mở Auto Task (chạy hàng loạt)", icon: "pi pi-list", function: open("autotask") },
  ],
  menuCommands: [{ path: ["Comfy Studio"], commands: ["ComfyStudio.open", "ComfyStudio.autotask"] }],
});
