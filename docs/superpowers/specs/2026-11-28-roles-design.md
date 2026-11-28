# Phân quyền theo vị trí và team (`aiws/config/roles.yaml`)

Ngày: 28/11/2026. Trạng thái: người dùng đã duyệt (28/11).

## 1. Mục đích

Một dự án dùng AIWS có nhiều người với vị trí khác nhau (PM, owner, techlead, developer, tester, BrSE...) và có thể
chia thành nhiều team. Hôm nay AIWS chỉ phân biệt **người** và **AI**: mọi lệnh human-only (`approve`, `reject`,
`answer`, `redesign`, `revise`, `resume`, `abandon`, `unlock`) ai chạy cũng được; tên người duyệt lấy từ `AIWS_USER`
hoặc `git config user.name`, được ghi vào `aiws/work/<REQ>/approvals/*.yaml` nhưng không bị kiểm.

Người dùng muốn: người phụ trách khai báo trong **một file** ai giữ vị trí gì, mỗi vị trí được làm gì; nhiều người
chung một vị trí; vị trí cao làm được việc của vị trí thấp; PM (người quyết định cao nhất) duyệt một mình là đủ; dự án
chia nhiều team, **mỗi team có techlead là người cao nhất của team**.

## 2. Mục tiêu, không làm, phản mục tiêu

Mục tiêu
- File `aiws/config/roles.yaml` (tuỳ chọn) khai báo vị trí, quyền, người, team, và vị trí cần duyệt ở mỗi cổng.
- CLI từ chối sớm khi người chạy lệnh không có quyền (hàng rào nhắc, tự khai được).
- CI (`aiws check approvals` trong `aiws-gates.yml`) chặn thật: mỗi bản ghi approval phải do người có đúng vị trí tạo.
- Cổng duyệt cần nhiều vị trí (ví dụ `pr` cần techlead và tester), mỗi người chỉ tính một vị trí.
- Vị trí `final_say` duyệt một mình là đủ, phải ghi lý do.

Không làm (bản này)
- Team chia theo phần code (team FE, team BE cùng một REQ, quyền theo thư mục `source-*`).
- Đồng bộ với GitHub Teams / GitLab groups; thay luật bắt buộc reviewer của GitHub/GitLab.
- Quyền theo từng file; giao diện sửa `roles.yaml`.
- Chặn thật các lệnh không để lại bản ghi approval (`run`, `stop`, `new`...): chỉ CLI kiểm, CI không thấy được.

Phản mục tiêu (làm xong mà dính một trong những điều này là hỏng)
- Workspace không có `roles.yaml` chạy khác hôm nay.
- Một REQ kẹt cứng không ai duyệt được (luôn còn đường: vị trí `final_say` toàn dự án).
- Tài liệu nói CLI "bảo mật": CLI chỉ là nhắc; chặn thật là CI cộng CODEOWNERS (và chữ ký commit nếu bật).
- Nhánh PR tự sửa `roles.yaml` để tự cấp quyền mà CI vẫn cho qua.

## 3. Cách làm đã chọn (Approaches)

- A. Chỉ kiểm ở CLI trên máy: nhỏ, nhưng đổi `git config user.email` là qua. Loại.
- **B. CLI + CI (người dùng chọn):** CLI nhắc sớm; `aiws check approvals` trên CI đối chiếu bản ghi với `roles.yaml`
  của nhánh base; CODEOWNERS khoá `roles.yaml`; `require_signed: true` thêm chữ ký commit.
- C. Dựa hẳn vào GitHub/GitLab (CODEOWNERS + required reviewers): chỉ phủ cổng PR, không phủ cổng design, không có
  BrSE trả lời câu hỏi hay kế thừa vị trí, mỗi nền tảng cấu hình một kiểu. Loại.

## 4. File `aiws/config/roles.yaml`

```yaml
roles:
  developer: { can: [new, run, resume, stop] }
  tester:    { can: [approve.pr] }
  testlead:  { inherits: [tester], can: [approve.design, reject] }
  brse:      { can: [new.from-issue, new.from-doc, answer] }
  techlead:  { inherits: [developer, testlead], can: [approve.design, reject, redesign, revise], final_say: true }
  owner:     { inherits: [techlead, brse], can: [abandon, unlock, assign] }
  pm:        { inherits: [owner], final_say: true }

members:            # vị trí toàn dự án: áp dụng cho mọi REQ
  pm:   [an@cty.vn]
  brse: [khoa@cty.vn]

teams:              # vị trí trong team: chỉ áp dụng cho REQ của team đó
  thanh-toan:
    techlead:  [binh@cty.vn]
    developer: [dung@cty.vn, em@cty.vn]
    testlead:  [ha@cty.vn]
    tester:    [lan@cty.vn]
  tai-khoan:
    techlead:  [chi@cty.vn]
    developer: [giang@cty.vn]
    tester:    [ha@cty.vn]

gates:
  design: { needs: [techlead, testlead] }   # test spec được duyệt cùng design
  pr:     { needs: [techlead, tester] }
```

Tên vị trí trong mẫu (Claude chọn, viết liền chữ thường cho thống nhất): `pm`, `owner`, `techlead`, `testlead`,
`tester`, `developer`, `brse`.

Quy tắc
- **Tên vị trí do người dùng tự đặt**: mẫu trên chỉ là ví dụ. Thêm `testlead: { inherits: [tester], ... }` hay
  `qa`, `ba`... không cần đổi code; code không gán nghĩa riêng cho tên nào.
- **Không có file = tắt hẳn**, AIWS chạy như hôm nay. Có file = bật cho mọi lệnh trong danh sách `can` dưới đây.
- **Danh sách quyền (`can`)** dùng tên lệnh hiện có: `new`, `new.from-issue`, `new.from-doc`, `run`, `resume`,
  `stop`, `answer`, `approve.design`, `approve.pr`, `reject` (cả hai cổng; `reject.design`/`reject.pr` để giới
  hạn một cổng), `redesign`, `revise`, `abandon`, `unlock`, `assign` (lệnh mới, mục 6). Lệnh chỉ đọc (`status`,
  `board`, `report`, `trace`, `stats`, `gate` khi chỉ xem, `check`, `drift`...) không cần quyền. `init`, `sync`,
  `upgrade`, `detect`, `discover`, `guard`, `prompt`, `estimate` không thuộc phạm vi phân quyền bản này.
- **Kế thừa** (`inherits`): vị trí nhận mọi quyền của vị trí được kế thừa, bắc cầu. Vòng lặp = lỗi cấu hình.
  Kế thừa cũng cho phép đứng thay vị trí đó ở cổng duyệt (techlead kế thừa tester thì có thể đếm là tester).
- **Nhiều người một vị trí**: danh sách email. Một người có thể ở nhiều vị trí, nhiều team.
- **Phạm vi**: vị trí khai trong `members` áp dụng cho mọi REQ; khai trong `teams.<team>` chỉ áp dụng cho REQ có
  `team` đó. Vị trí của một người với một REQ = vị trí toàn dự án ∪ vị trí trong team của REQ, rồi mở rộng kế thừa.
- **`final_say: true`**: người giữ vị trí này có thể duyệt một mình là đủ cho mọi cổng trong phạm vi của họ (toàn
  dự án nếu khai ở `members`, chỉ REQ của team nếu khai ở `teams`), khi chạy `--final -m "lý do"` (mục 10); bản
  ghi có `final_say: true`. Không có `--final` thì là một phiếu bình thường.
  Mẫu mặc định cho techlead `final_say` = "mỗi team có techlead là người cao nhất"; PM là người cao nhất toàn dự án.
- **`gates.<gate>.needs`**: các vị trí phải duyệt, mỗi vị trí một người khác nhau. Mặc định khi thiếu mục `gates`
  hoặc thiếu một cổng: một người có quyền `approve.<gate>` là đủ (như hôm nay).
- **Tách file theo team** (cho dự án đông người): mỗi team có thể nằm trong file riêng
  `aiws/config/teams/<team>.yaml` (nội dung = phần thân của `teams.<team>`: `techlead: [...]`, `developer: [...]`).
  Tên file = tên team, người dùng tự đặt (`team-1`, `thanh-toan`...; chữ, số, `-`, `_`). Người dùng đã chọn tách
  file theo team (28/11). Một team khai ở cả `roles.yaml` và file riêng = lỗi. Vị trí (`roles`), người toàn dự án
  (`members`) và `gates` chỉ khai ở `roles.yaml`, nên file team chỉ gán người vào vị trí có sẵn, không tạo được
  quyền mới. CODEOWNERS giao mỗi file team cho techlead của team đó, `roles.yaml` cho PM/owner. CI đọc cả thư mục
  `teams/` từ nhánh base như `roles.yaml`.
- **Nhận diện người**: email từ `git config user.email`, so sánh không phân biệt hoa thường. `AIWS_USER` chỉ còn là
  tên hiển thị, không cấp quyền. Không có email = từ chối lệnh cần quyền, nói rõ cách đặt.

## 5. Cổng duyệt nhiều người

Hôm nay một `aiws approve` ghi bản ghi rồi chuyển phase ngay. Khi `needs` có nhiều vị trí hoặc người duyệt không phải
`final_say`:
- `aiws approve REQ design|pr [--as <vị trí>]` ghi bản ghi `approvals/<gate>-NN.yaml` có thêm `email`, `role`
  (vị trí được đếm) và commit như hôm nay. Không có `--as`: chọn vị trí đầu tiên trong `needs` còn thiếu mà người
  đó đứng được (trực tiếp hoặc qua kế thừa).
- Chỉ chuyển phase khi mọi vị trí trong `needs` đã có một người khác nhau duyệt **trong vòng hiện tại**, hoặc có một
  bản ghi `final_say`. Chưa đủ: in "đang chờ: tester" và giữ nguyên phase.
- **Vòng hiện tại** = các bản ghi tạo sau lần gần nhất REQ vào phase cổng đó (theo `history` trong `state.yaml`).
  Một `reject` của bất kỳ người có quyền nào có hiệu lực ngay như hôm nay và kết thúc vòng.
- Một người duyệt hai lần trong cùng vòng: từ chối. Một người không đếm được cho vị trí nào còn thiếu: từ chối, nói
  rõ vị trí còn thiếu và ai giữ chúng.
- Cổng design: mọi bản ghi `approved` của vòng phải khớp hash artifact hiện tại (`designApprovalStatus` mở rộng từ
  "bản ghi cuối" sang "mọi bản ghi của vòng").
- Cổng pr: mỗi người chạy `aiws approve pr` kiểm merge như hôm nay; bước chuyển sang knowledge chỉ chạy ở lần đủ người.
  Ghi rõ trong tài liệu: cổng `pr` của aiws chạy sau khi PR đã merge trên host, nên "hai người xem code trước khi
  merge" vẫn là việc của required reviewers trên GitHub/GitLab.
- `aiws gate`, `aiws status`, `aiws board`, `aiws report` hiển thị vị trí còn thiếu ở cổng đang chờ.

## 6. Team của REQ

- `aiws new REQ-007 --team thanh-toan` (cả `--from-issue`, `--from-doc`) ghi `team: thanh-toan` vào `state.yaml`.
  Team không có trong `roles.yaml` = lỗi. Có `teams` mà không truyền `--team`: REQ không thuộc team nào, chỉ vị trí
  toàn dự án áp dụng (cảnh báo khi tạo).
- Lệnh mới `aiws assign REQ-007 --team tai-khoan`: đổi team, cần quyền `assign` (theo vị trí của người đó với REQ
  trước khi đổi, hoặc toàn dự án), human-only, ghi `history` và commit như các lệnh human khác.

## 7. Kiểm ở CI (`aiws check approvals`)

Ngoài các kiểm hiện có (chữ ký khi `require_signed`, design approval còn hợp lệ):
- Đọc `roles.yaml` **của nhánh base** (`git show <remote>/<base>:aiws/config/roles.yaml`, base lấy như
  `approvePr`); nếu base không có file thì tắt phần kiểm vị trí. Không bao giờ dùng bản trên nhánh PR.
- Với mỗi bản ghi approval, tìm commit đã thêm nó: email tác giả commit phải bằng `email` trong bản ghi, và người đó
  phải giữ `role` ghi trong bản ghi (hoặc `final_say`) với team của REQ, theo `roles.yaml` của base.
- Với mỗi cổng REQ đã đi qua: vòng cuối phải đủ `needs` theo mục 5.
- `aiws check roles`: kiểm cú pháp `roles.yaml` (vị trí lạ, quyền lạ, vòng kế thừa, team/gate trỏ vị trí không có);
  chạy trong `aiws-gates.yml` và trong kiểm cấu hình sẵn có nếu có.

## 8. Tài liệu và mẫu

- Kit mang theo `aiws/config/roles.example.yaml` (chú thích tiếng Việt như các file config khác), không mang
  `roles.yaml` để không bật ngầm.
- README.md + README.vi.md, `aiws/docs/handbook*.md`, `aiws/docs/spec-v1.md`: mục phân quyền, gồm khuyến nghị
  CODEOWNERS (`aiws/config/roles.yaml @<owner>`) và `require_signed`, và giới hạn ở mục 2.
- `AGENTS.md`: `roles.yaml` thuộc `aiws/config/` nên đã nằm trong vùng AI không được sửa; không cần luật mới.

## 9. Quyết định của Claude sau lượt soát (người dùng kiểm lại được)

- **Bản ghi duyệt dở ở cổng `pr`**: người duyệt đầu tiên tạo nhánh `aiws/REQ-x-knowledge` như hôm nay và ghi bản ghi
  của mình lên đó; người sau ghi tiếp trên nhánh đó. Phase knowledge chỉ bắt đầu khi đủ `needs`.
- **CI kiểm bản ghi nào**: chỉ các bản ghi được thêm trong các commit của PR (`base..head`). Bản ghi đã có trên base
  (có thể đã qua squash/rebase, tác giả commit là người merge) không kiểm lại. Bản ghi cũ không có `email`/`role`
  (tạo trước khi có `roles.yaml`) bỏ qua kèm cảnh báo.
- **Không có email người**: lệnh cần quyền bị từ chối. Bot/tự động hoá được khai bằng email của nó trong `members`
  như một người.
- **Bản ghi duyệt dở không sửa `state.yaml`**: số người đã duyệt tính từ các file trong `approvals/`; `history` chỉ
  ghi khi cổng đủ người. Tên file theo người (`<gate>-<vòng>-<email rút gọn>.yaml`) để hai máy không đặt trùng tên.

## 10. Câu hỏi đã chốt

Người dùng đã trả lời (28/11):
- **Duyệt từ nhiều máy: tự fetch + push.** Khi có remote, `aiws approve`/`reject` ở cổng có `needs` kéo nhánh REQ
  (hoặc nhánh knowledge ở cổng `pr`) về bằng fast-forward trước khi ghi, rồi push commit duyệt lên. Push bị từ chối
  vì người khác vừa đẩy: fetch lại, tính lại vòng, thử lại một lần, sau đó báo lỗi rõ. Không có remote: chỉ commit
  trên máy như hôm nay.
- **`final_say` bật bằng cờ.** Mặc định người có `final_say` duyệt như một phiếu bình thường cho vị trí của họ.
  Chỉ `aiws approve ... --final -m "lý do"` mới đủ một mình; `--final` không có `-m` hoặc không có `final_say`
  = từ chối.

## 11. Để lại cho người xây

- Cấu trúc module (gợi ý: `src/roles.js` thuần, dễ test; nối vào `requireHuman`/các lệnh trong `commands.js`).
- Thông điệp lỗi cụ thể, cách đọc vòng từ `history`, cách tìm commit thêm bản ghi trong CI.
- Có thêm `roles.example.yaml` vào kit manifest hay không, theo cách `aiws upgrade` đang xử lý file config.
- Test: node test như `test/*.test.js` hiện có; phủ không-có-file, kế thừa, team, `final_say`, nhiều người, vòng
  sau reject, CI đọc base chứ không đọc nhánh PR.
