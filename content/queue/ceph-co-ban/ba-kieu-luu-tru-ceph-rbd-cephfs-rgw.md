---
title: Ba kiểu lưu trữ của Ceph: RBD, CephFS và RGW, chọn loại nào cho việc gì
tags: ceph, rbd, cephfs, rgw, lưu trữ
type: note
---

> [!TLDR]
> - RBD cho ổ đĩa khối (máy ảo, cơ sở dữ liệu), CephFS cho thư mục dùng chung nhiều máy, RGW cho object qua giao thức S3 hoặc Swift.
> - Cả ba cùng nằm trên một cụm RADOS và dùng pool riêng; mỗi pool phải gắn với một "application" tương ứng.
> - Chọn theo cách ứng dụng truy cập dữ liệu: khối, tập tin hay HTTP object.

## Mở đầu

Một cụm Ceph không chỉ làm một việc. Cùng các OSD ấy có thể phục vụ ổ đĩa cho máy ảo, thư mục chung cho nhóm máy, và kho object cho ứng dụng web. Phần khái niệm nền (MON, OSD, CRUSH, pool, PG) nằm trong [[Kiến trúc Ceph: MON, OSD, MGR và thuật toán CRUSH đặt dữ liệu]]; bài này tập trung vào ba "cửa" và cách chọn giữa chúng.

Mỗi cửa dùng pool riêng. Theo tài liệu Ceph, mỗi pool phải được gắn với một ứng dụng trước khi dùng, bằng lệnh:

```
ceph osd pool application enable <tên-pool> <ứng-dụng>
```

với ứng dụng là `rbd`, `cephfs` hoặc `rgw`. Pool của CephFS và RGW thường được gắn tự động, còn pool RBD nên được khởi tạo bằng lệnh `rbd pool init`.

## RBD: ổ đĩa khối

RBD (RADOS Block Device) cung cấp "image", tức một ổ đĩa ảo có dung lượng cố định mà máy chủ hay máy ảo thấy như đĩa thường, rồi tự tạo hệ thống tập tin lên trên. Dữ liệu của image được băm thành nhiều object rải trên các OSD, nên một image không bị giới hạn bởi một ổ vật lý.

Dùng khi: ổ đĩa cho máy ảo, volume cho container, cơ sở dữ liệu cần đĩa riêng cho từng máy.

### Thực hành tối thiểu

Chạy trên một máy có quyền quản trị cụm (ví dụ trong `cephadm shell`). Tên pool và image dưới đây chỉ là ví dụ.

```
# tạo pool (số PG để mặc định cho autoscaler lo) rồi khởi tạo cho RBD
ceph osd pool create vm-disks
rbd pool init vm-disks

# tạo image 1024 MB (mặc định đơn vị là megabyte)
rbd create --size 1024 vm-disks/disk01

# liệt kê và xem thông tin
rbd ls vm-disks
rbd info vm-disks/disk01
```

Xoá image bằng `rbd rm vm-disks/disk01`. Lệnh này xoá dữ liệu vĩnh viễn; nếu muốn có đường lùi, dùng `rbd trash mv vm-disks/disk01` để chuyển vào thùng rác trước, và chỉ `rbd trash rm` khi chắc chắn.

## CephFS: hệ thống tập tin dùng chung

CephFS cho nhiều máy cùng gắn một cây thư mục, giống một NFS nhưng nằm trên Ceph. Nó cần thêm **MDS** để quản lý siêu dữ liệu. Tài liệu Ceph yêu cầu tối thiểu hai pool: một cho siêu dữ liệu, một cho dữ liệu.

```
ceph osd pool create cephfs_data
ceph osd pool create cephfs_metadata
ceph fs new cephfs cephfs_metadata cephfs_data

# kiểm tra
ceph fs ls
ceph mds stat
```

Ví dụ kết quả của `ceph mds stat` trên hệ thống một MDS có dạng `cephfs-1/1/1 up {0=a=up:active}`, nghĩa là MDS đang ở trạng thái `active`. Mỗi file system có tập MDS riêng, nên hãy chuẩn bị đủ daemon dự phòng (standby).

Dùng khi: thư mục home dùng chung, kho dữ liệu cho nhiều worker cùng đọc ghi, nơi cần ngữ nghĩa thư mục thật.

Lưu ý: nếu client không chỉ rõ tên file system khi gắn, `ceph fs set-default` quyết định file system nào hiện ra. Điều này quan trọng khi cụm có nhiều file system.

## RGW: object qua S3 và Swift

RGW (RADOS Gateway) là dịch vụ HTTP tên `radosgw`, đứng giữa ứng dụng và cụm. Theo tài liệu, nó hỗ trợ một tập con lớn của API Amazon S3 và của OpenStack Swift, hai API dùng chung một không gian tên nên dữ liệu ghi bằng API này có thể đọc bằng API kia. RGW có quản lý người dùng riêng và không dùng MDS.

Tạo người dùng (ví dụ, `example-user` chỉ là tên minh hoạ):

```
radosgw-admin user create --uid=example-user --display-name="Example User"
```

Kết quả có mảng `keys` chứa `access_key` và `secret_key` để dùng với mọi client tương thích S3. Hãy coi hai khoá này như mật khẩu: không dán vào tài liệu, kho mã hay kênh chat.

Phần giao thức S3 (ký yêu cầu, URL có chữ ký tạm, chính sách bucket) vẫn như với bất kỳ dịch vụ S3 nào, nên bài này không lặp lại; xem [[Ký yêu cầu S3, URL có chữ ký tạm và chính sách truy cập bucket]]. Để nắm vì sao object khác tập tin, xem [[Object, bucket và key trong object storage: khác tập tin và thư mục ở chỗ nào]].

Dùng khi: lưu ảnh, bản sao lưu, tệp tải lên của ứng dụng web, hoặc bất cứ thứ gì truy cập qua HTTP và không cần sửa từng phần của tệp.

## Chọn loại nào?

| Câu hỏi | Gợi ý |
| --- | --- |
| Hệ điều hành cần một "ổ đĩa" riêng? | RBD |
| Nhiều máy cùng đọc ghi một cây thư mục? | CephFS |
| Ứng dụng nói S3 hoặc Swift qua HTTP? | RGW |

Một vài nguyên tắc thực tế:

- Đừng ép CephFS làm kho object cho ứng dụng web; RGW sinh ra cho việc đó.
- Đừng gắn cùng một image RBD cho hai máy ghi cùng lúc với hệ thống tập tin thường; hệ thống tập tin thường không được thiết kế cho nhiều máy cùng ghi và sẽ hỏng dữ liệu.
- Pool dùng mã hoá chống xoá làm pool dữ liệu cho RBD hoặc CephFS cần bật `allow_ec_overwrites`; hãy đọc kỹ tài liệu trước khi chọn hướng này.

## Tóm lại

RBD, CephFS và RGW là ba cách truy cập cùng một kho RADOS. Chọn theo cách ứng dụng của bạn đọc ghi dữ liệu, tạo pool riêng cho từng loại, và nhớ gắn đúng "application" cho pool. Sau khi cụm chạy, việc quan trọng tiếp theo là giám sát, xem bài kế tiếp về theo dõi sức khoẻ cụm và xử lý OSD hỏng.

Bài chỉ mang tính giải thích; lệnh cụ thể có thể khác theo bản Ceph, hãy đối chiếu tài liệu đúng bản bạn dùng.

## Tham khảo

- [Basic Block Device Commands](https://docs.ceph.com/en/latest/rbd/rados-rbd-cmds/)
- [Create a Ceph File System](https://docs.ceph.com/en/latest/cephfs/createfs/)
- [Ceph Object Gateway](https://docs.ceph.com/en/latest/radosgw/)
- [Ceph Object Gateway Admin Guide](https://docs.ceph.com/en/latest/radosgw/admin/)
- [Pools](https://docs.ceph.com/en/latest/rados/operations/pools/)
