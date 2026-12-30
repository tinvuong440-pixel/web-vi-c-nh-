# Nhà Chung — Website Đăng ký Lịch Việc Nhà (Apple-Style)

Website giúp mọi người trong nhà cùng đăng ký lịch công việc hàng tuần (nấu ăn sáng/tối 7 ngày, dọn dẹp & đổ rác tầng 1, tầng trệt, dọn phòng bếp), tối ưu cho điện thoại lẫn máy tính và theo dõi check-in đúng hạn bằng ô khoanh tròn kiểu Apple Reminders.

## Chạy ứng dụng

```powershell
uv run uvicorn backend.main:app --host 0.0.0.0 --port 8000
```

- Mở trên máy tính: `http://localhost:8000`
- Mở trên điện thoại cùng Wi-Fi: `http://<IP-máy-tính>:8000` (dùng nút Chia sẻ trên thanh tiêu đề để sao chép link).

## Kiểm thử

```powershell
uv run python -m unittest discover -s tests -v
```
