# Hướng dẫn đưa Nhà Chung lên GitHub & Chạy 24/7

Website **Nhà Chung** có đầy đủ **Backend Python/FastAPI + Đăng ký/Đăng nhập + Database SQLite + Đồng bộ SSE thời gian thực**. Vì vậy:
- **Vercel (chỉ hosting frontend tĩnh)** không tự chạy được phần Backend FastAPI & SQLite.
- Phương án dễ nhất, miễn phí và ổn định 24/7 là **GitHub → Render** (hoặc **Railway** / **Google Cloud Run**).

---

## Cách 1: GitHub → Render (Dễ nhất, 3 phút xong)
1. Truy cập [Render](https://render.com/) và đăng nhập bằng **GitHub**.
2. Chọn **New + → Blueprint** (hoặc **Web Service**) → chọn repository **`tinvuong440-pixel/web-vi-c-nh-`**.
3. Render tự đọc file `render.yaml` và `Dockerfile`:
   - Region: `Singapore` (gần Việt Nam, nhanh).
   - Health Check: `/api/health`.
   - Auto-Deploy: **Bật** — mỗi lần push code mới lên `main`, Render tự build và cập nhật web.
4. Nhấn **Apply / Deploy Web Service** → nhận link `https://nha-chung-web.onrender.com` có sẵn HTTPS.

### Bí kíp giữ web thức 24/7 & không mất dữ liệu
- **Chống ngủ (Keep-Alive)**: Đăng ký tài khoản miễn phí tại [UptimeRobot](https://uptimerobot.com/), thêm HTTP monitor trỏ tới `https://<ten-web>/api/health` mỗi **5–10 phút**. UptimeRobot sẽ báo email ngay nếu web sập và giữ server luôn phản hồi nhanh.
- **Lưu dữ liệu bền vững**:
  - Trên gói **Render Free**, ổ đĩa sẽ reset khi redeploy. Để giữ vĩnh viễn tài khoản/lịch/nợ nấu ăn khi dùng lâu dài:
    - Nâng cấp Render **Persistent Disk** gắn vào `/app/data`, **HOẶC**
    - Triển khai trên **Google Cloud Run** (`project-018b132f-cc0e-4b49-beb`) kèm biến môi trường `GCS_BACKUP_BUCKET` (đã tích hợp sẵn tự sao lưu & khôi phục SQLite trong `backend/gcs_sync.py`).

---

## Cách 2: GitHub → Google Cloud Run (`project-018b132f-cc0e-4b49-beb`)
Xem chi tiết tại [DEPLOY_CLOUD_RUN.md](DEPLOY_CLOUD_RUN.md) (dùng `Dockerfile`, `cloudbuild.yaml` và `.github/workflows/deploy-cloud-run.yml`).
