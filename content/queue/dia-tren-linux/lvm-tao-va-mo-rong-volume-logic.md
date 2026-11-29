---
title: LVM trên Ubuntu 24.04: tạo volume logic và mở rộng ổ không cần gỡ gắn
tags: linux, ubuntu, lvm, lưu trữ, ext4
type: lab
---

> [!TLDR]
> - LVM đặt một lớp trung gian giữa ổ đĩa và hệ thống tệp: PV (ổ vật lý) gom vào VG (nhóm), rồi cắt thành LV (volume logic).
> - Mở rộng bằng `lvextend -r` là đủ cho ext4: kích thước volume và hệ thống tệp cùng tăng, khi đang gắn.
> - Thu nhỏ volume nguy hiểm hơn nhiều so với mở rộng; hãy sao lưu trước mọi thay đổi.

## Mở đầu

Phân vùng thường (xem bài về `lsblk`, `parted` và `mkfs.ext4` ở đầu chuỗi) có một điểm yếu: khi đầy, bạn khó mở rộng vì phân vùng nằm cố định trên một ổ. **LVM (Logical Volume Manager)** giải quyết bằng cách tách "dung lượng" khỏi "ổ vật lý". Bạn gom nhiều ổ hoặc phân vùng thành một bể dung lượng chung, rồi cắt bể đó thành các volume có thể phóng to khi cần, thường là ngay khi dịch vụ vẫn chạy.

Ba thuật ngữ cần nhớ:

- **PV (Physical Volume)**: ổ hoặc phân vùng được đăng ký cho LVM dùng.
- **VG (Volume Group)**: nhóm gồm một hoặc nhiều PV, là bể dung lượng.
- **LV (Logical Volume)**: phần cắt ra từ VG; trên LV bạn tạo hệ thống tệp và gắn như một ổ bình thường. Đường dẫn có dạng `/dev/<tên VG>/<tên LV>`.

Bài này dùng Ubuntu 24.04 LTS và hệ thống tệp ext4.

## Mục tiêu và chuẩn bị

Mục tiêu: tạo một VG từ một ổ trống, tạo một LV, gắn nó, rồi mở rộng LV khi đang dùng.

Chuẩn bị:

- Quyền `sudo`, gói `lvm2` (`sudo apt install lvm2` nếu chưa có).
- Một ổ trống `/dev/sdb` để thực hành; sau này thêm ổ `/dev/sdc` để mở rộng. Tên thiết bị trên máy bạn có thể khác.

> **Cảnh báo:** `pvcreate` ghi đè phần đầu thiết bị và làm mất dữ liệu cũ trên đó. Chỉ dùng cho ổ trống và đã xác nhận tên bằng `lsblk`.

## Các bước

### Bước 1: tạo PV và VG

```bash
sudo pvcreate /dev/sdb
sudo vgcreate vg_data /dev/sdb
```

Xem lại bằng `sudo pvs` và `sudo vgs`; cột `VFree` của `vgs` là dung lượng còn chưa cắt.

### Bước 2: tạo LV, hệ thống tệp và gắn

```bash
sudo lvcreate -L 10G -n lv_app vg_data
sudo mkfs.ext4 /dev/vg_data/lv_app
sudo mkdir -p /srv/app
sudo mount /dev/vg_data/lv_app /srv/app
```

`-L 10G` chọn kích thước 10 GiB (ổ của bạn cần lớn hơn mức này), `-n` đặt tên LV. Nếu muốn dùng toàn bộ phần trống, thay bằng `-l 100%FREE`. Xem danh sách bằng `sudo lvs`.

Để gắn lâu dài, bạn cần dòng tương ứng trong `/etc/fstab`; cách làm an toàn nằm ở bài [[fstab trên Ubuntu 24.04: gắn ổ khi khởi động an toàn bằng UUID và nofail]].

### Bước 3: mở rộng khi còn dung lượng trong VG

Nếu `VFree` còn chỗ, tăng thêm 5 GiB và đồng thời mở rộng hệ thống tệp:

```bash
sudo lvextend -r -L +5G /dev/vg_data/lv_app
```

Tuỳ chọn `-r` (`--resizefs`) gọi công cụ đổi cỡ hệ thống tệp phù hợp (với ext4 là `resize2fs`) ngay sau khi tăng LV. Bạn không cần gỡ gắn với ext4 khi phóng to. `-L +5G` nghĩa là cộng thêm 5 GiB; viết `-L 15G` (không có dấu cộng) nghĩa là đặt cỡ cuối cùng bằng 15 GiB.

### Bước 4: mở rộng khi VG đã hết chỗ

Thêm một ổ trống `/dev/sdc` vào VG, rồi mở rộng LV:

```bash
sudo pvcreate /dev/sdc
sudo vgextend vg_data /dev/sdc
sudo lvextend -r -l +100%FREE /dev/vg_data/lv_app
```

Ở bước này LV mới trải trên hai ổ vật lý. Đây là điểm mạnh của LVM nhưng cũng là rủi ro: mất một trong hai ổ có thể làm hỏng cả volume. LVM tự nó không phải là sao lưu và không thay thế RAID.

## Kiểm tra

```bash
sudo vgs
sudo lvs
df -h /srv/app
```

`lvs` cho biết kích thước LV mới, còn `df -h` xác nhận hệ thống tệp đã nhìn thấy dung lượng thêm. Nếu `lvs` đã tăng mà `df` chưa đổi, hệ thống tệp chưa được mở rộng: chạy `sudo resize2fs /dev/vg_data/lv_app` với ext4. Với XFS, lệnh tương ứng là `sudo xfs_growfs /srv/app`, chạy trên điểm gắn.

Sau khi đổi cỡ, nếu dịch vụ của bạn dùng thư mục này, hãy kiểm tra dịch vụ vẫn chạy bình thường bằng cách xem trạng thái như hướng dẫn trong [[systemctl trên Ubuntu 24.04: bật, tắt, khởi động lại dịch vụ và xem trạng thái]].

## Lỗi hay gặp

- **`Insufficient free space`.** VG không còn đủ chỗ; xem `vgs`, hoặc thêm ổ theo bước 4.
- **Quên `-r`.** LV lớn hơn nhưng hệ thống tệp vẫn nhỏ; xử lý như phần Kiểm tra.
- **Thu nhỏ LV.** `lvreduce` với ext4 đòi hỏi gỡ gắn, thu nhỏ hệ thống tệp trước rồi mới thu LV; làm sai thứ tự sẽ cắt mất dữ liệu. XFS không thu nhỏ được. Nếu chưa thật cần, đừng làm.
- **Đoán sai tên ổ khi `pvcreate`.** Lệnh có thể từ chối nếu nhận ra chữ ký hệ thống tệp, nhưng đừng trông chờ vào điều đó; luôn kiểm tra `lsblk -f` trước.
- **Tên VG trùng.** Hai ổ chuyển từ máy khác sang có thể trùng tên VG; hãy đổi tên bằng `vgrename` trước khi dùng chung.

## Tóm lại

LVM cho bạn dung lượng linh hoạt: `pvcreate` và `vgcreate` dựng bể, `lvcreate` cắt volume, `lvextend -r` phóng to cả volume lẫn hệ thống tệp khi đang chạy. Phóng to dễ và an toàn; thu nhỏ thì rủi ro, nên hãy tính dư dung lượng từ đầu và luôn có sao lưu riêng.

## Tham khảo

- [lvcreate(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/lvcreate.8.html)
- [lvextend(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/lvextend.8.html)
- [pvcreate(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/pvcreate.8.html)
- [vgcreate(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/vgcreate.8.html)
- [resize2fs(8) - Ubuntu 24.04](https://manpages.ubuntu.com/manpages/noble/man8/resize2fs.8.html)
