# Hướng dẫn đưa Nhà Chung lên GitHub + Google Cloud Run (Duy trì 24/7)

## Kiến trúc tối ưu cho Project `project-018b132f-cc0e-4b49-beb`
- **Google Cloud Run (`asia-southeast1` - Singapore)**: Chạy container Python/FastAPI (`Dockerfile`), tự ngủ khi không có người dùng (`--min-instances=0`, tiết kiệm chi phí Free Tier) và tự bật lại trong ~1–2 giây khi mở web trên điện thoại.
- **Tự động sao lưu & khôi phục SQLite với Google Cloud Storage ([gcs_sync.py](backend/gcs_sync.py))**:
  - Thay vì mount FUSE (dễ kẹt khóa file SQLite), app tự tải bản sao lưu `house_schedule.db` từ Cloud Storage khi khởi động và tự động backup an toàn sau mỗi thao tác ghi cũng như khi tắt container.
- **GitHub Actions CI/CD (`.github/workflows/deploy-cloud-run.yml`)** & **Cloud Build (`cloudbuild.yaml`)**: Tự chạy `unittest` kiểm tra trước rồi deploy lên Cloud Run khi push code lên nhánh `main`.

---

## Lệnh cài công cụ trên Windows
```powershell
winget install --id Google.CloudSDK --accept-package-agreements --accept-source-agreements
winget install --id Git.Git --accept-package-agreements --accept-source-agreements
winget install --id GitHub.cli --accept-package-agreements --accept-source-agreements
```

## Deploy thủ công lên Cloud Run
```powershell
gcloud auth login
gcloud config set project project-018b132f-cc0e-4b49-beb --quiet
gcloud storage buckets create gs://project-018b132f-cc0e-4b49-beb-house-data --location=asia-southeast1 --project=project-018b132f-cc0e-4b49-beb --quiet
gcloud run deploy nha-chung-web --source . --project=project-018b132f-cc0e-4b49-beb --region=asia-southeast1 --allow-unauthenticated --min-instances=0 --max-instances=1 --set-env-vars="HOUSE_DATA_DIR=/app/data,GCS_BACKUP_BUCKET=project-018b132f-cc0e-4b49-beb-house-data" --quiet
```
