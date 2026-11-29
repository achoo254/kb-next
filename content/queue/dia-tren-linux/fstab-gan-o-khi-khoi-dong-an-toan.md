---
title: fstab trên Ubuntu 24.04: gắn ổ khi khởi động an toàn bằng UUID và nofail
tags: linux, ubuntu, fstab, mount, uuid
type: lab
---

> [!TLDR]
> - `/etc/fstab` liệt kê ổ nào được gắn vào đâu mỗi lần khởi động; sai một dòng có thể làm máy không lên được.
> - Dùng `UUID=` thay vì `/dev/sdb1`, thêm `nofail` cho ổ phụ, và luôn thử bằng `findmnt --verify` và `mount -a` trước khi khởi động lại.
> - Giữ bản sao `fstab` và một phiên SSH đang mở khi sửa.

## Mục tiêu

Bài này hướng dẫn gắn lâu dài một hệ thống tệp ext4 (tạo trên volume LVM hoặc phân vùng thường) vào `/srv/app` trên Ubuntu 24.04 LTS, sao cho máy vẫn khởi động được kể cả khi ổ vắng mặt. Bài giải thích vì sao fstab hỏng lại nguy hiểm và cách tự kiểm tra trước khi khởi động lại.

## Chuẩn bị

- Quyền `sudo`; hệ thống tệp đã được tạo bằng `mkfs.ext4` .
- Một thư mục làm điểm gắn: `sudo mkdir -p /srv/app`.
- Một phiên SSH hoặc bảng điều khiển dự phòng còn mở, để sửa lại nếu có lỗi.
- Bản sao lưu: `sudo cp /etc/fstab /etc/fstab.bak`.

> **Cảnh báo:** dòng sai trong `/etc/fstab` có thể khiến máy rơi vào chế độ khẩn cấp (emergency mode) khi khởi động, cần vào bảng điều khiển trực tiếp để sửa. Máy từ xa không có bảng điều khiển thì rủi ro càng lớn.

## Các bước

### Bước 1: đọc cấu trúc một dòng

Mỗi dòng của fstab có sáu trường, cách nhau bằng khoảng trắng:

```text
<thiết bị>  <điểm gắn>  <loại>  <tuỳ chọn>  <dump>  <fsck>
```

Ví dụ:

```text
UUID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx  /srv/app  ext4  defaults,nofail  0  2
```

Trường `dump` thường để `0`. Trường `fsck` là thứ tự kiểm tra hệ thống tệp lúc khởi động: `1` dành cho hệ thống tệp gốc `/`, `2` cho các hệ thống tệp khác, `0` là không kiểm tra.

### Bước 2: lấy UUID

```bash
sudo blkid /dev/vg_data/lv_app
lsblk -f
```

Tên như `/dev/sdb1` có thể đổi khi bạn thêm hoặc đổi thứ tự ổ, còn UUID gắn với hệ thống tệp nên ổn định. Với LVM, đường dẫn `/dev/<VG>/<LV>` cũng ổn định, nhưng UUID vẫn là lựa chọn nhất quán.

### Bước 3: thêm dòng vào fstab

```bash
sudo nano /etc/fstab
```

Thêm dòng ở cuối với UUID thật của bạn (như ví dụ trên). Ý nghĩa tuỳ chọn:

- `defaults`: bộ tuỳ chọn mặc định (`rw`, `suid`, `dev`, `exec`, `auto`, `nouser`, `async`).
- `nofail`: nếu thiết bị không có mặt, quá trình khởi động không bị coi là lỗi. Nên dùng cho ổ dữ liệu phụ; **không** dùng cho ổ mà hệ thống không thể chạy thiếu nó.
- `x-systemd.device-timeout=10s` (tuỳ chọn thêm): giới hạn thời gian systemd chờ thiết bị xuất hiện, thay vì chờ lâu rồi mới bỏ.

### Bước 4: kiểm tra trước khi khởi động lại

```bash
sudo findmnt --verify
sudo systemctl daemon-reload
sudo mount -a
findmnt /srv/app
```

`findmnt --verify` đọc fstab và báo lỗi cú pháp, UUID không tồn tại hay điểm gắn thiếu. `daemon-reload` nạp lại các unit mount mà systemd sinh từ fstab. `mount -a` gắn mọi mục chưa gắn; nếu nó báo lỗi thì sửa ngay, đừng khởi động lại.

## Kiểm tra

Chỉ khi `mount -a` thành công và `findmnt /srv/app` hiện đúng thiết bị:

1. Ghi thử một tệp vào `/srv/app`.
2. Khởi động lại bằng `sudo reboot` khi bạn vẫn có đường vào dự phòng.
3. Sau khi lên, chạy `findmnt /srv/app` và `df -h /srv/app`.

Nếu ổ chứa dữ liệu mà dịch vụ cần, kiểm tra dịch vụ chạy đúng sau khi gắn bằng `systemctl status`, như trong [[systemctl trên Ubuntu 24.04: bật, tắt, khởi động lại dịch vụ và xem trạng thái]]. Với Docker, nhớ rằng dữ liệu volume mặc định nằm dưới thư mục dữ liệu của Docker, nên muốn dùng ổ riêng bạn phải đặt nó vào đúng chỗ; đọc [[Volume có tên và bind mount: dữ liệu sống ở đâu khi container bị xoá]] để biết dữ liệu nằm ở đâu.

## Lỗi hay gặp

- **Gõ sai UUID hoặc điểm gắn.** `findmnt --verify` bắt được phần lớn; nếu bạn không chạy, máy có thể vào emergency mode.
- **Điểm gắn chưa tạo.** `mount` báo thư mục không tồn tại; tạo bằng `mkdir -p`.
- **Dùng `nofail` rồi quên.** Ổ vắng mặt thì dịch vụ vẫn khởi động nhưng ghi dữ liệu vào thư mục trống của ổ gốc, tưởng đã lưu vào ổ phụ. Với dịch vụ quan trọng, hãy thêm kiểm tra điểm gắn.
- **Dấu cách trong tuỳ chọn.** Các tuỳ chọn cách nhau bằng dấu phẩy, không có khoảng trắng.
- **Sửa fstab nhưng quên `daemon-reload`.** systemd có thể còn giữ cấu hình cũ cho tới khi nạp lại.
- **Khôi phục sau sự cố.** Vào emergency mode, đưa `/etc/fstab.bak` trở lại hoặc đặt dấu `#` ở đầu dòng lỗi, rồi khởi động lại.

## Tóm lại

Một dòng fstab an toàn gồm UUID thay vì tên thiết bị, `nofail` cho ổ phụ, và quy trình thử `findmnt --verify`, `daemon-reload`, `mount -a` trước khi reboot. Giữ bản sao lưu và đường vào dự phòng; phần lớn sự cố khởi động do fstab đều tránh được bằng ba lệnh kiểm tra này.

## Tham khảo

- [fstab(5) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man5/fstab.5.html)
- [findmnt(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/findmnt.8.html)
- [systemd.mount(5) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man5/systemd.mount.5.html)
- [blkid(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/blkid.8.html)
