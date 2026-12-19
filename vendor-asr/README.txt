文字起こし：Safari / iPadOS 26以降の WebGPU と HTTPS（Kotoba版は shader-f16 も） が必要です。
Transformers.js 3.8.1 (Apache 2.0), npm @huggingface/transformers:
https://www.npmjs.com/package/@huggingface/transformers/v/3.8.1
ONNX Runtime Web 1.22.0-dev.20250409-89f8206ba4 (MIT), npm onnxruntime-web:
https://www.npmjs.com/package/onnxruntime-web/v/1.22.0-dev.20250409-89f8206ba4
同梱の WASM は ONNX の実行部品です。モデル自体は同梱しません。

Whisper Small 多言語 (日本語対応、約302 MB), Xenova/whisper-small:
https://huggingface.co/Xenova/whisper-small/tree/2d67713f236afa48a18992566e7647f6ca848e13
Kotoba-Whisper v2.2 日本語（約538 MB）, willopcbeta/kotoba-whisper-v2.2-ONNX:
https://huggingface.co/willopcbeta/kotoba-whisper-v2.2-ONNX/tree/6ef91f73abcb5380e04de3d3a1c8f56d6d75b810
元モデル (Apache 2.0):
https://huggingface.co/openai/whisper-small
https://huggingface.co/kotoba-tech/kotoba-whisper-v2.2

利用者の操作で初回取得を許可したときだけ、公開されている固定リビジョンのモデルファイルを取得します。音声や動画、文字起こしは送信しません。SafariのCache Storageに保存し、推論は端末内のWebGPUで行います。Safariが容量不足等で保存データを消した場合は取得し直す必要があります。モデルを切り替えた場合も初回は取得が必要です。

本体での速度は未測定です。録音1分を使って、両パスが終わるまでの実時間を測り、その23倍を目安にできます（初回取得は別）。無音の量、発話量、発熱によって変動します。推論中にページを閉じると処理は止まります。すでに完了した範囲は端末内のチェックポイントから再利用します。
