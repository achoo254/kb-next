---
title: Kiến trúc Ceph: MON, OSD, MGR và thuật toán CRUSH đặt dữ liệu
tags: ceph, rados, crush, osd, kiến trúc
type: note
---

> [!TLDR]
> - Ceph lưu mọi thứ trong RADOS, một kho object phân tán; RBD, CephFS và RGW chỉ là ba "cửa" đặt lên trên nó.
> - MON giữ bản đồ cụm và bầu đa số (quorum), OSD giữ dữ liệu thật, MGR gom số liệu và chạy các module như dashboard hay Prometheus.
> - CRUSH là phép tính để client tự biết dữ liệu nằm ở OSD nào, không cần hỏi một máy "điều phối" trung tâm.

## Mở đầu

Ceph là hệ thống lưu trữ phân tán mã nguồn mở: nhiều máy chủ góp ổ đĩa lại thành một kho chung, dữ liệu được nhân bản hoặc mã hoá chống xoá để một ổ, thậm chí một máy hỏng thì dữ liệu vẫn còn. Bài này giải thích các thành phần chính và cách Ceph quyết định "dữ liệu nằm ở đâu". Nếu bạn chưa quen với khái niệm lưu trữ theo object, hãy đọc trước [[Object, bucket và key trong object storage: khác tập tin và thư mục ở chỗ nào]].

Về phiên bản: theo trang phát hành của tài liệu Ceph, tính đến tháng 11/2026 có ba bản đang được hỗ trợ là Umbrella (21.2.0), Tentacle (20.2.5) và Squid (19.2.7, dự kiến hết hỗ trợ ngày 02/12/2026). Các khái niệm trong bài giữ ổn định qua các bản này, nhưng lệnh chi tiết nên đối chiếu tài liệu đúng bản bạn chạy.

## RADOS: nền của mọi thứ

Tài liệu Ceph gọi RADOS là kho object nằm dưới mọi dịch vụ của Ceph. Ba dịch vụ bạn hay nghe tới đều đi qua thư viện `librados` để nói chuyện với RADOS:

- **RBD**: ổ đĩa khối (block device).
- **CephFS**: hệ thống tập tin dùng chung.
- **RGW**: cổng object tương thích S3 và Swift.

Vì thế, hiểu RADOS là hiểu phần lớn Ceph. Bài kế tiếp trong chuỗi sẽ đi sâu vào ba cửa này.

## Các daemon chính

Một cụm Ceph là tập hợp các tiến trình (daemon) chạy trên nhiều máy:

### MON (Monitor)

MON giữ "bản đồ cụm" (cluster map): danh sách MON, OSD, pool, quy tắc đặt dữ liệu và trạng thái hiện tại. Các MON bỏ phiếu để thống nhất bản đồ, nên cụm chỉ hoạt động khi đa số MON còn liên lạc được với nhau; nhóm đa số đó gọi là **quorum**. Vì cần "đa số" nên người ta thường chạy số MON lẻ: với ba MON, cụm chịu được mất một MON; với hai MON, mất một là mất đa số.

### OSD (Object Storage Daemon)

Thường mỗi ổ đĩa dữ liệu có một OSD phụ trách. OSD lưu object, nhân bản sang OSD khác, báo cáo nhịp tim (heartbeat), tham gia phục hồi và cân bằng lại dữ liệu khi cụm thay đổi. Tài liệu Ceph nhắc rằng máy chứa OSD cần đủ CPU, RAM và mạng, vì các việc nền này tốn tài nguyên chứ không chỉ "đọc ghi đĩa".

### MGR (Manager)

MGR thu số liệu vận hành và chạy các module mở rộng, ví dụ module `prometheus` xuất metric cho hệ thống giám sát (xem [[Cảnh báo với Prometheus và Alertmanager: metric khác log thế nào]]). Khác với MON, MGR không quyết định dữ liệu nằm đâu; nó là lớp quan sát và quản trị.

### MDS (Metadata Server)

Chỉ cần khi dùng CephFS: MDS quản lý siêu dữ liệu của cây thư mục (tên, quyền, cấu trúc). RBD và RGW không dùng MDS.

## Pool và placement group

Dữ liệu trong RADOS được chia vào các **pool**, giống "ngăn" logic mang chính sách riêng (số bản sao, quy tắc đặt, ứng dụng dùng nó). Mỗi pool lại được chia thành nhiều **placement group (PG)**. Theo tài liệu, mỗi object thuộc đúng một PG và mỗi PG thuộc đúng một pool; Ceph quản lý dữ liệu ở mức PG, không phải từng object, nên cụm có hàng triệu object vẫn quản lý được.

Số PG của pool (`pg_num`) có thể do bộ tự điều chỉnh (autoscaler) đặt theo mức dùng thực tế. Mỗi pool có chế độ `pg_autoscale_mode` là `off`, `on` hoặc `warn`.

Về an toàn dữ liệu, tài liệu cho biết mặc định Ceph giữ ba bản sao của dữ liệu trong pool nhân bản. Pool cũng có thể dùng mã hoá chống xoá (erasure coding) với K mảnh dữ liệu và M mảnh dự phòng, tốn ít dung lượng hơn nhân bản nhưng đổi lại phức tạp hơn khi vận hành.

## CRUSH: tự tính chỗ đặt dữ liệu

Câu hỏi then chốt của mọi kho phân tán: làm sao biết object nằm ở máy nào? Nhiều hệ thống dùng một bảng tra tập trung, bảng ấy dễ thành điểm nghẽn. Ceph dùng **CRUSH**, một thuật toán tính toán. Theo tài liệu, client tự tính vị trí object rồi nói chuyện trực tiếp với OSD, nên không cần máy môi giới ở giữa.

Quy trình đơn giản hoá: tên object được băm để chọn PG; CRUSH nhận PG cùng bản đồ cụm và quy tắc, rồi trả về danh sách OSD phụ trách PG đó. Ai có cùng bản đồ thì tính ra cùng kết quả.

### Cây CRUSH, bucket và vùng lỗi

Bản đồ CRUSH mô tả cụm dưới dạng cây: lá là OSD (như `osd.0`), các nút bên trong là **bucket** có kiểu như `host`, `rack`, `row`, `datacenter`, và gốc là `root` (thường tên `default`). Mỗi thiết bị có trọng số phản ánh dung lượng, thường tính theo TiB, và trọng số cộng dồn lên các bucket cha: ổ càng to nhận càng nhiều dữ liệu.

**Vùng lỗi (failure domain)** quyết định các bản sao phải tách xa nhau tới mức nào. Với vùng lỗi `host`, ba bản sao nằm trên ba máy khác nhau; với `rack`, chúng nằm ở ba tủ khác nhau. Chọn vùng lỗi hợp lý là quyết định lập kế hoạch quan trọng, nhất là với cụm lớn.

### Quy tắc và device class

Một rule CRUSH nói "lấy từ root nào, tách theo vùng lỗi nào, chỉ dùng loại thiết bị nào". OSD tự gán lớp thiết bị (`hdd`, `ssd`, `nvme`) khi khởi động, nên bạn có thể tạo pool nhanh chỉ dùng SSD:

```
# xem cây OSD và trọng số
ceph osd tree

# tạo rule nhân bản: root default, vùng lỗi host, chỉ lớp ssd
ceph osd crush rule create-replicated fast-rule default host ssd

# gán rule cho pool
ceph osd pool set mypool crush_rule fast-rule
```

Lưu ý: đổi `crush_rule` của pool đang chứa dữ liệu sẽ làm Ceph di chuyển dữ liệu, tải đĩa và mạng tăng đáng kể trong lúc đó. Hãy làm ngoài giờ cao điểm và theo dõi tiến độ bằng `ceph -s`.

## Ví dụ: ghi một object

1. Client hỏi MON lấy bản đồ cụm (một lần, sau đó cập nhật khi bản đồ đổi).
2. Client băm tên object ra PG, dùng CRUSH để biết OSD chính và các OSD phụ.
3. Client gửi dữ liệu thẳng tới OSD chính.
4. OSD chính chuyển bản sao sang các OSD phụ, rồi xác nhận khi đủ yêu cầu của pool.

Chính vì client tính được vị trí, thêm OSD hay thêm máy không tạo ra một "bảng tra" khổng lồ cần cập nhật; Ceph chỉ cần cân bằng lại các PG bị ảnh hưởng.

## Tóm lại

- RADOS là kho object nền; RBD, CephFS, RGW là các cửa phía trên.
- MON giữ bản đồ và bầu quorum, OSD giữ dữ liệu, MGR quan sát và mở rộng, MDS chỉ dành cho CephFS.
- Pool chia thành PG; CRUSH tính ra OSD phụ trách mỗi PG, theo cây bucket và vùng lỗi bạn chọn.
- Chọn vùng lỗi và lớp thiết bị ngay từ đầu, vì đổi sau đồng nghĩa với di chuyển dữ liệu.

Bài viết chỉ giải thích khái niệm; khi triển khai thật, hãy đối chiếu tài liệu đúng bản Ceph bạn dùng.

## Tham khảo

- [Ceph Architecture](https://docs.ceph.com/en/latest/architecture/)
- [CRUSH Maps](https://docs.ceph.com/en/latest/rados/operations/crush-map/)
- [Placement Groups](https://docs.ceph.com/en/latest/rados/operations/placement-groups/)
- [Pools](https://docs.ceph.com/en/latest/rados/operations/pools/)
- [Ceph Releases](https://docs.ceph.com/en/latest/releases/)
