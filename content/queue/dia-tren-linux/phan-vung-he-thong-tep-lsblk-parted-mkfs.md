---
title: Phân vùng và hệ thống tệp trên Ubuntu 24.04: lsblk, parted và mkfs.ext4
tags: linux, ubuntu, phân vùng, ext4, parted
type: lab
---

> [!TLDR]
> - Một ổ đĩa mới phải qua ba bước mới dùng được: bảng phân vùng, phân vùng, hệ thống tệp.
> - `lsblk` để nhìn, `parted` để chia, `mkfs.ext4` để tạo hệ thống tệp, `mount` để gắn.
> - Ghi nhầm vào ổ đã có dữ liệu sẽ mất dữ liệu: luôn kiểm tra tên thiết bị và sao lưu trước.

## Mục tiêu

Sau bài này bạn biết nhìn danh sách ổ đĩa trên Ubuntu 24.04 LTS, tạo bảng phân vùng GPT và một phân vùng trên ổ trống, tạo hệ thống tệp ext4 và gắn thử vào một thư mục. Bài là phần đầu của chuỗi về đĩa trên Linux; các bài sau nói về LVM và tệp `/etc/fstab`.

Ba khái niệm cần phân biệt:

- **Ổ đĩa (block device)**: thiết bị lưu trữ thô, ví dụ `/dev/sdb` hoặc `/dev/vdb` trên máy ảo.
- **Phân vùng (partition)**: một đoạn của ổ, ví dụ `/dev/sdb1`. Thông tin chia đoạn nằm trong **bảng phân vùng**; GPT là kiểu hiện đại, thay MBR cũ vốn giới hạn ở 2 TiB.
- **Hệ thống tệp (file system)**: cấu trúc ghi tên tệp, thư mục và quyền lên phân vùng. ext4 là lựa chọn mặc định phổ biến trên Ubuntu.

## Chuẩn bị

- Một máy Ubuntu 24.04 LTS và quyền `sudo`.
- Một ổ **trống, không chứa dữ liệu cần giữ**. Trong bài ổ này là `/dev/sdb`; trên máy của bạn có thể là tên khác như `/dev/vdb`.
- Gói `parted`. Nếu chưa có: `sudo apt install parted`.

> **Cảnh báo:** các lệnh `parted mklabel` và `mkfs` bên dưới xoá dữ liệu trên thiết bị được chọn. Hãy sao lưu trước, và đừng bao giờ chạy chúng lên ổ chứa hệ điều hành hay dữ liệu đang dùng.

## Các bước

### Bước 1: nhìn danh sách ổ

```bash
lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINTS
```

Cột `TYPE` cho biết `disk` hay `part`. Ổ mới thường chỉ có dòng `disk`, không có phân vùng con và `FSTYPE` để trống. Ổ chứa hệ điều hành có `MOUNTPOINTS` là `/`. Xác nhận tên ổ trống bằng dung lượng: nhầm tên là lỗi nguy hiểm nhất của cả bài.

### Bước 2: tạo bảng phân vùng GPT

```bash
sudo parted /dev/sdb --script mklabel gpt
```

Tuỳ chọn `--script` (viết tắt `-s`) cho `parted` chạy không hỏi lại, vì vậy hãy kiểm tra tên thiết bị thêm một lần trước khi nhấn Enter.

### Bước 3: tạo một phân vùng chiếm toàn bộ ổ

```bash
sudo parted /dev/sdb --script mkpart data ext4 1MiB 100%
```

Giải thích: `data` là nhãn phân vùng trong GPT, `ext4` chỉ là gợi ý loại hệ thống tệp ghi trong bảng phân vùng (chưa tạo hệ thống tệp), `1MiB` là điểm bắt đầu để phân vùng căn chỉnh đúng, `100%` là điểm kết thúc. Xem kết quả:

```bash
sudo parted /dev/sdb --script print
lsblk /dev/sdb
```

Bạn sẽ thấy phân vùng mới `/dev/sdb1`.

### Bước 4: tạo hệ thống tệp ext4

```bash
sudo mkfs.ext4 -L dulieu /dev/sdb1
```

`-L` đặt nhãn cho hệ thống tệp. Lệnh in ra UUID của hệ thống tệp; bạn cũng xem lại được bằng `lsblk -f` hoặc `sudo blkid /dev/sdb1`.

### Bước 5: gắn thử vào một thư mục

```bash
sudo mkdir -p /mnt/dulieu
sudo mount /dev/sdb1 /mnt/dulieu
```

Cách gắn này chỉ có hiệu lực tới lần khởi động lại. Để gắn lâu dài, xem bài [[fstab trên Ubuntu 24.04: gắn ổ khi khởi động an toàn bằng UUID và nofail]].

## Kiểm tra

```bash
findmnt /mnt/dulieu
df -h /mnt/dulieu
lsblk -f /dev/sdb
```

`findmnt` cho biết thiết bị và loại hệ thống tệp đang gắn; `df -h` cho biết dung lượng khả dụng; `lsblk -f` hiện `FSTYPE` là `ext4` và nhãn `dulieu`. Thử tạo một tệp: `sudo touch /mnt/dulieu/thu.txt`. Khi xong, gỡ gắn bằng `sudo umount /mnt/dulieu`.

Lưu ý ext4 dành sẵn một phần dung lượng (mặc định 5%) cho người dùng root, nên `df` có thể cho số khả dụng nhỏ hơn dung lượng ổ một chút. Đó là bình thường.

## Lỗi hay gặp

- **Nhầm tên thiết bị.** Tên `/dev/sdX` có thể đổi giữa các lần khởi động khi gắn thêm ổ. Trước mỗi thao tác phá huỷ, chạy lại `lsblk` để đối chiếu dung lượng.
- **`mount: wrong fs type, bad option, bad superblock`.** Thường là phân vùng chưa có hệ thống tệp hoặc bạn gõ nhầm thiết bị; kiểm tra bằng `lsblk -f`.
- **`target is busy` khi `umount`.** Có tiến trình đang dùng thư mục; thoát khỏi thư mục đó (`cd /`) hoặc dùng `findmnt` rồi xem tiến trình giữ thư mục.
- **`mkfs` từ chối vì thiết bị đang gắn.** Gỡ gắn trước; nếu đó là ổ hệ thống thì dừng lại, bạn đã chọn sai thiết bị.
- **Tạo hệ thống tệp lên cả ổ không có phân vùng.** Chạy được, nhưng khó mở rộng và dễ gây nhầm lẫn cho công cụ khác; nên tạo bảng phân vùng trước như trong bài.

## Tóm lại

Quy trình là: `lsblk` để xác nhận ổ, `parted` để tạo GPT và phân vùng, `mkfs.ext4` để tạo hệ thống tệp, `mount` để dùng, rồi `findmnt`/`df -h` để kiểm tra. Mọi lệnh ghi lên đĩa đều không hoàn tác được, nên hãy đọc kỹ tên thiết bị. Bài tiếp theo trong chuỗi là [[LVM trên Ubuntu 24.04: tạo volume logic và mở rộng ổ không cần gỡ gắn]], cho phép đổi kích thước linh hoạt hơn phân vùng thường.

## Tham khảo

- [parted(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/parted.8.html)
- [mkfs.ext4(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/mkfs.ext4.8.html)
- [lsblk(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/lsblk.8.html)
- [findmnt(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/findmnt.8.html)
- [blkid(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/blkid.8.html)
