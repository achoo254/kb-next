---
title: Theo dõi sức khoẻ cụm Ceph và xử lý khi một OSD hỏng
tags: ceph, osd, giám sát, vận hành, sự cố
type: process
---

> [!TLDR]
> - Bắt đầu mọi lần kiểm tra bằng `ceph -s` và `ceph health detail`; mục tiêu là `HEALTH_OK` và các PG ở trạng thái `active+clean`.
> - OSD `down` nhưng còn `in` nghĩa là có sự cố; sau 600 giây mặc định, Monitor đánh dấu nó `out` và dữ liệu bắt đầu được dựng lại ở nơi khác.
> - Thay ổ hỏng đúng quy trình (`out` → `safe-to-destroy` → `destroy` → chuẩn bị đĩa mới) và không dùng `--force` khi chưa hiểu hậu quả.

## Mục tiêu

Sau bài này bạn biết đọc trạng thái của cụm Ceph, hiểu các trạng thái OSD và PG hay gặp, và biết các bước thay một ổ đĩa OSD hỏng mà không mất dữ liệu. Hiểu biết nền về OSD, PG và pool nằm ở [[Kiến trúc Ceph: MON, OSD, MGR và thuật toán CRUSH đặt dữ liệu]]; nếu bạn chưa phân biệt RBD, CephFS và RGW, xem [[Ba kiểu lưu trữ của Ceph: RBD, CephFS và RGW, chọn loại nào cho việc gì]].

## Chuẩn bị

- Một máy có quyền quản trị cụm (có keyring admin), ví dụ chạy trong `cephadm shell` trên nút quản trị.
- Biết cụm được triển khai bằng gì: bài này mô tả quy trình **thủ công** theo tài liệu Ceph cho cụm không do cephadm quản lý. Với cụm cephadm, tài liệu hướng dẫn dùng bộ điều phối (orchestrator) để gỡ OSD; hãy đọc phần đó trước khi làm.
- Quyền vật lý hoặc người trực tại trung tâm dữ liệu để thay đĩa.
- Kiểm tra dung lượng: gỡ OSD làm dữ liệu dồn sang các OSD khác, nên cụm không được ở gần ngưỡng đầy (`full_ratio`).

## Các bước

### 1. Đọc bức tranh tổng thể

```
ceph -s              # trạng thái cụm: health, MON, MGR, OSD, PG
ceph health detail   # liệt kê cụ thể từng cảnh báo
```

Tài liệu Ceph lưu ý rằng `HEALTH_OK` không phải lúc nào cũng có ngay, ví dụ vừa khởi động lại cụm hay vừa thêm hoặc bớt OSD; trạng thái tạm thời là bình thường. Vấn đề bền vững, như dữ liệu PG không nhất quán, sinh cảnh báo `PG_DAMAGED` và `OSD_SCRUB_ERRORS` ở mức `HEALTH_ERR` và cần sửa chữa.

### 2. Đọc trạng thái OSD

```
ceph osd stat   # tổng số OSD, bao nhiêu up, bao nhiêu in
ceph osd tree   # cây OSD, giúp tìm máy nào có OSD down
```

Mỗi OSD có hai cặp trạng thái độc lập: `up` (tiến trình đang chạy) hoặc `down`; `in` (đang được dùng để chứa dữ liệu) hoặc `out`. Theo tài liệu, OSD `down` mà vẫn `in` là dấu hiệu cụm không khoẻ. OSD `down` chỉ bị Monitor đánh dấu `out` sau một khoảng, mặc định `mon_osd_down_out_interval` là 600 giây. Khoảng chờ này tránh việc dựng lại dữ liệu ồ ạt chỉ vì một máy khởi động lại chớp nhoáng.

### 3. Đọc trạng thái PG

```
ceph pg stat
```

Trạng thái mong muốn là `active+clean`. Trạng thái `degraded` nghĩa là một số object chưa có đủ số bản sao pool yêu cầu, thường vì có OSD `down`. Theo tài liệu, PG `active+degraded` vẫn phục vụ đọc ghi được; cụm đang chạy với mức dự phòng thấp hơn, nên đây là lúc cần hành động nhanh, nhưng chưa phải mất dữ liệu.

### 4. Bảo trì có kế hoạch: dùng `noout`

Nếu bạn chủ động tắt một máy để bảo trì ngắn, hãy báo trước để Ceph không dựng lại dữ liệu:

```
ceph osd set noout     # ngăn Monitor tự đánh dấu OSD là out
# ... bảo trì, khởi động lại máy ...
ceph osd unset noout   # nhớ bỏ cờ khi xong
```

Quên `unset noout` là lỗi hay gặp: về sau khi có OSD hỏng thật, cụm sẽ không tự dựng lại dữ liệu.

### 5. Thay OSD hỏng (giữ nguyên ID)

Các bước sau theo mục "Replacing an OSD" của tài liệu Ceph cho cụm không do cephadm quản lý. Thay vì xoá hẳn OSD, ta giữ lại ID và mục CRUSH của nó.

```
# a) nếu OSD còn "in", đánh dấu out để dữ liệu dời đi
ceph osd out {id}

# b) chờ tới khi huỷ OSD là an toàn
while ! ceph osd safe-to-destroy osd.{id} ; do sleep 10 ; done

# c) dừng tiến trình trên máy chứa nó (destroy yêu cầu OSD đã down)
sudo systemctl stop ceph-osd@{id}

# d) huỷ OSD nhưng giữ ID
ceph osd destroy {id}
```

Cảnh báo: `ceph osd destroy` xoá khoá CephX và dữ liệu cấu hình của OSD; với OSD mã hoá, dữ liệu trên đĩa cũ không bao giờ đọc lại được. Chỉ chạy khi `safe-to-destroy` đã báo an toàn.

Sau khi cắm đĩa mới (ví dụ `/dev/sdX`), chuẩn bị và kích hoạt bằng `ceph-volume`:

```
# CẢNH BÁO: lệnh zap xoá toàn bộ dữ liệu trên đĩa; kiểm tra thật kỹ tên thiết bị
ceph-volume lvm zap --destroy /dev/sdX

# tạo OSD mới với ID đã huỷ, gộp bước chuẩn bị và kích hoạt
ceph-volume lvm create --osd-id {id} --data /dev/sdX
```

Với trường hợp cần xoá hẳn OSD thay vì thay, tài liệu mô tả: `ceph osd out {id}`, dừng daemon, rồi `ceph osd purge {id}`. Lệnh `purge` kiểm tra `safe-to-destroy` trước; cờ `--force` bỏ qua kiểm tra này và có thể gây mất dữ liệu vĩnh viễn, nên đừng dùng nếu chưa hiểu rõ.

## Kiểm tra

- `ceph osd tree`: OSD mới xuất hiện đúng máy và ở trạng thái `up`, `in`.
- `ceph -s` hoặc `ceph -w`: theo dõi dữ liệu được dựng lại; khi xong, PG trở về `active+clean`.
- `ceph health detail`: không còn cảnh báo liên quan OSD vừa thay.

## Lỗi hay gặp

- **Quên bỏ cờ `noout`**: cụm không tự phục hồi khi OSD hỏng thật.
- **Cụm quá đầy khi gỡ OSD**: dữ liệu dồn sang OSD khác có thể đẩy chúng vượt ngưỡng đầy; kiểm tra dung lượng trước.
- **PG kẹt ở `active+remapped` trên cụm nhỏ**: tài liệu gợi ý chạy `ceph osd in {id}` rồi `ceph osd crush reweight osd.{id} 0` thay vì để OSD ở trạng thái `out`.
- **Dùng `--force` hoặc `zap` nhầm đĩa**: mất dữ liệu không khôi phục được.
- **Chỉ nhìn `HEALTH_OK`**: hãy theo dõi cả xu hướng dung lượng và số OSD `up`/`in`.

## Tóm lại

Kiểm tra thường xuyên bằng `ceph -s` và `ceph health detail`, hiểu bốn trạng thái `up/down` và `in/out`, dùng `noout` khi bảo trì có kế hoạch và thay đĩa theo trình tự `out` → `safe-to-destroy` → `destroy`. Để được báo tự động thay vì kiểm tra bằng tay, bật module `prometheus` của MGR (lệnh `ceph mgr module enable prometheus`; theo tài liệu, mặc định mở cổng 9283 ở đường dẫn `/metrics`) rồi đặt cảnh báo như trong [[Cảnh báo với Prometheus và Alertmanager: metric khác log thế nào]].

Bài chỉ giải thích quy trình theo tài liệu; trên cụm thật, hãy đối chiếu tài liệu đúng bản Ceph và thử ở môi trường không quan trọng trước.

## Tham khảo

- [Monitoring OSDs and PGs](https://docs.ceph.com/en/latest/rados/operations/monitoring-osd-pg/)
- [Adding/Removing OSDs](https://docs.ceph.com/en/latest/rados/operations/add-or-rm-osds/)
- [Prometheus Module](https://docs.ceph.com/en/latest/mgr/prometheus/)
- [Placement Groups](https://docs.ceph.com/en/latest/rados/operations/placement-groups/)
