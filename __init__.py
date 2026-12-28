# Comfy Studio — giao diện web chạy ngay trên ComfyUI (Colab V7). File do notebook (Cell 2b) ghi ra; sửa trong notebook.
#   <URL ComfyUI>/studio   : Tạo ảnh · Auto Task · Sửa ảnh · Video H3 · Storyboard · Upscale · Lịch sử · Wildcards · Model · Hàng đợi · Cài đặt
#   <URL ComfyUI>/autotask : riêng trang Auto Task (chạy hàng loạt Krea2 / Z-Image Turbo)
# Runner chạy trong tiến trình ComfyUI: đóng tab vẫn chạy tiếp; ComfyUI khởi động lại thì chạy tiếp task dở.
import traceback

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}
WEB_DIRECTORY = "./js"

try:
    from .core import SAVER, TASKS_FILE, load
    from .api import register_routes
    from .runner import RUNNER, watch_progress

    SAVER.start()
    load()
    register_routes()
    watch_progress()
    RUNNER.start()
    print(f"[Comfy Studio] giao diện: <URL ComfyUI>/studio · lưu task ở {TASKS_FILE}")
except Exception as error:
    traceback.print_exc()
    print("[Comfy Studio] không khởi động được:", error)
