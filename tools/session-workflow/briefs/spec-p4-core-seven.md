# 主幹模型的 7 個反例：縮短後的步驟與要回答的事

來源：claude/p4-core-model 7414706e930e5dac39e564185e493f4f3b7b80d4 的 p4-core.model.mjs，隨機種子 1～24,000。縮短的程式是 p4-core-shrink.mjs（把模型檔複製成 mm.mjs，尾端加 `export {step,checkRests,checkConverges,randomStep,LENGTH,stateOf};`）。

不變式：適用對象＝每一筆會被多台電腦改的列｜時間點＝任一次匯入或回答之後｜正確答案＝任何人看得到的一次修改，不是還在，就是有人被問過。

六個「不提示的遺失」不能列為已知限制。逐一回答：

1. 用產品（不是模型）重放這幾步，最後使用者少了什麼內容？寫出改前改後的欄位值。
2. 是真的遺失，還是檢查把「改了又改回同樣內容」也算成一次修改？後者就改檢查，並說明為什麼改檢查不會放過真的遺失（附一個改壞後仍會紅的錯版）。
3. 真的遺失：根因在哪一條式子，用既有的式子修，不加例外。

## 已定案（06:50）：第一碼怎麼比

審查用產品重放證實 23722 是真遺失（H）。最短：A 還在 1.7；A 作廢 → B 也作廢 → B 匯入 A（相同）→ A 取消作廢 → C 匯入 A（相同）→ C 匯入 B ⇒ C 的「取消作廢」無聲消失。

規則：兩邊有共同的第一碼，而且**不是兩邊各有一個對方沒有的第一碼**時，其餘第一碼不比；否則全部都比。

- 為什麼站得住：只有一邊多出第一碼時，那一碼站在和共同碼相同的內容上，或之後計過一次，那一次會比出來。兩邊各多一個，就是兩份各自改過的內容。
- 「有任何共同的碼或作者就不比」**不採用**：獨立模型裡和現行規則一樣會遺失。種子 20993 的多問先留著。
- 證據：獨立模型 200,000 段，現行遺失 119、改後 0，多問 0.3%；主幹模型 24,000 段，23722 消失、沒有新增；審查的模型窮舉 396 → 0、隨機 26 → 0。
- 「遺失」的定義（07:00 依審查改嚴，取代上一版）：
  - 沒看過的修改裡，有任何一次是 1.8 計過次的（含回答），不管有沒有淨改動，一定要問過。
  - 只有沒看過的全是 1.7 的修改時，才看和共同起點比有沒有淨改動；改了又改回起點的不算。
  - 第三句（08:35 定稿，取代 08:25 的字面；那個字面在正確規則下會誤報，審查實測 10,000 段誤報 42 與 7 次）：沒看過的那次 1.7 修改 e，只有在另一邊看過一次同樣內容的修改 i，而且 i 的依據（只算兩邊都知道的）不比 e 少時，才可以不提；否則一定要問過。
    - 式子：對 row.h & ~other.h 的每個 1.7 修改 e，要有 i ∈ other.h，says(i) = says(e)，且 (base(e) & ~base(i) & ~bit(i) & other.h) = 0；有就扣掉 e 和 base(e) & ~other.h。最後剩 0 才算沒遺失。base(e) 是那次修改之前那一列的 h。
    - 邊界：第一句優先。扣掉的只能是 1.7 的修改；base(e) 裡有另一邊沒看過、1.8 計過次的修改時，不可以跟著扣掉，仍要問過。
    - 例：23722 要問，C 寫 N2 時沒看過 N1，A 那次 N1→N2 看過。自己改了又改回、別人之後另寫同樣的字，不問。
    - 寫法可參考 claude/rt-p4-core 0619339ba79395d4c62b5472d48663fec53d7b95 的 tests/storage/rt-p4-core/settled.ts 的 unseen()。
  - 主幹模型的檢查照這兩句改，並附錯版「改回原文的那邊讓步」，它要紅。

規則模型：models/first-codes.mjs
例外：共同第一碼時不比其餘第一碼｜基本式子缺了：會遮蔽文字的電腦不能留第一碼，全部都比會一直再問｜錯版：全部都比

其餘五個種子，審查已用產品重放（claude/rt-p4-core e7dfe2b52a84a31decfc9e6b654b8e718321d519 的 seven.test.ts）：都不是遺失。17825、2790 是檢查在取用檔案時沒把本機看過的修改併進來；19191 內容都在；13681 產品走不到（回 not_found）；15536 是模型的「藏過」記號不該跨過升級。主幹先自己判完再對照，結論不同就提出；相同就改模型，讓這五個不再紅。

```
SEED 15536 {"old":"AB","upgraded":false,"apart":false,"forked":false,"redacts":false,"skew":[0,0,0]} 
  B: mask D | B: upgrade | B: save file | B<-0: import old copy | C: S contradicts | B<-C: import old copy, take back 
  silent loss: D: a change of the drawing went with it
SEED 17825 {"old":"","upgraded":false,"apart":true,"forked":false,"redacts":false,"skew":[0,0,0]} 
  B: unvoid E | A<-B: import only new | B: void E | A<-B: import | A<-C: import, answer local 
  silent loss: E: both changed and nobody was told
SEED 19191 {"old":"A","upgraded":false,"apart":false,"forked":false,"redacts":false,"skew":[0,0,0]} 
  B: archive K1 | A: supersede K1 | C<-B: import | C<-A: import only new | B: activate newest | C<-B: import, answer local | C<-A: import only new 
  silent loss: K1: both changed and nobody was told
SEED 23722 {"old":"A","upgraded":false,"apart":false,"forked":false,"redacts":false,"skew":[0,0,0]} 
  A: point J at N1 | C: point J at N2 | B<-C: import | B<-A: import, answer file | A: point J at N2 | C<-A: import, answer local | A: J by the Agent | C<-B: import, answer file | C<-A: import old copy, take back 
  silent loss: J: both changed and nobody was told
SEED 20993 {"old":"A","upgraded":false,"apart":false,"forked":false,"redacts":true,"skew":[0,0,0]} 
  B: secret edit K1 | C: delete project | C<-B: import, take back | C: same edit K1 
  answers do not settle: local
SEED 2790 {"old":"","upgraded":false,"apart":true,"forked":false,"redacts":false,"skew":[0,0,0]} 
  B: unvoid E | B: redraw D | A<-B: import old copy | B: void E | A<-B: import, answer file | C<-A: import 
  silent loss: E: both changed and nobody was told
SEED 13681 {"old":"A","upgraded":false,"apart":false,"forked":false,"redacts":false,"skew":[0,0,0]} 
  C: point J at N2 | C: J by a person | C: leave J out | C: reopen J | A: point J at N1 | C<-A: import old copy, take back 
  silent loss: J: who decided went
```
