# 主幹模型的 7 個反例：縮短後的步驟與要回答的事

來源：claude/p4-core-model 7414706e930e5dac39e564185e493f4f3b7b80d4 的 p4-core.model.mjs，隨機種子 1～24,000。縮短的程式是 p4-core-shrink.mjs（把模型檔複製成 mm.mjs，尾端加 `export {step,checkRests,checkConverges,randomStep,LENGTH,stateOf};`）。

不變式：適用對象＝每一筆會被多台電腦改的列｜時間點＝任一次匯入或回答之後｜正確答案＝任何人看得到的一次修改，不是還在，就是有人被問過。

六個「不提示的遺失」不能列為已知限制。逐一回答：

1. 用產品（不是模型）重放這幾步，最後使用者少了什麼內容？寫出改前改後的欄位值。
2. 是真的遺失，還是檢查把「改了又改回同樣內容」也算成一次修改？後者就改檢查，並說明為什麼改檢查不會放過真的遺失（附一個改壞後仍會紅的錯版）。
3. 真的遺失：根因在哪一條式子，用既有的式子修，不加例外。

種子 20993 是多問一次，不是遺失。候選「兩邊有任何共同的碼或作者，就不比第一碼」的理由是：有共同作者表示兩邊的歷史已經見過面。先在兩份獨立模型各跑：窮舉深度不低於現在、隨機不少於 24,000，遺失不得比現在多；兩份都過才採用，並取代現在「共同的第一碼」那句，不要兩句並存。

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

規則模型：無新規則（候選式子要先在兩份獨立模型驗過才採用，這份只要求查證）
