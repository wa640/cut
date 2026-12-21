/** Only these pinned model files can be downloaded. No media or transcript is sent. */
const ROOT = 'https://huggingface.co/';
const tiny = {
  id:'Xenova/whisper-tiny',revision:'5332fcc35e32a33b86612b9a57a89be7906102b1',
  label:'Whisper Tiny（日本語対応・最軽量）',dtype:'q4',
  files:{
    'config.json':2248,'generation_config.json':3716,'preprocessor_config.json':339,
    'tokenizer.json':2480466,'tokenizer_config.json':282683,
    'onnx/encoder_model_q4.onnx':9006044,'onnx/decoder_model_merged_q4.onnx':86739474,
  },
};
const base = {
  id:'Xenova/whisper-base',revision:'64da57285918e20ea79ea5c88eed7197933abaa8',
  label:'Whisper Base（日本語対応・省メモリ）',dtype:'q4',
  files:{
    'config.json':2248,'generation_config.json':3776,'preprocessor_config.json':339,
    'tokenizer.json':2480466,'tokenizer_config.json':282683,
    'onnx/encoder_model_q4.onnx':18749674,'onnx/decoder_model_merged_q4.onnx':123641874,
  },
};
const small = {
  id:'ggerganov/whisper.cpp',revision:'5359861c739e955e79d9a303bcbc70fb988958b1',
  label:'Whisper Small（省メモリ版・CPU）',format:'ggml-q5_1',
  files:{'ggml-small-q5_1.bin':190085487},
};
const basegap = {
  id:'ggerganov/whisper.cpp',revision:'5359861c739e955e79d9a303bcbc70fb988958b1',
  label:'Whisper Base（声の再確認・省メモリCPU）',format:'ggml-q5_1',
  files:{'ggml-base-q5_1.bin':59707625},
};
const reazon = {
  id:'reazon-research/reazonspeech-k2-v2',revision:'291488c8151be24d7da4bf7af26e533fad96e407',
  label:'ReazonSpeech int8（日本語専用・CPU）',format:'sherpa-transducer',
  files:{'encoder-epoch-99-avg-1.int8.onnx':154670139,'decoder-epoch-99-avg-1.onnx':11767836,
    'joiner-epoch-99-avg-1.int8.onnx':2696970,'tokens.txt':45754},
};
const kotoba = {
  id: 'willopcbeta/kotoba-whisper-v2.2-ONNX',
  revision: '6ef91f73abcb5380e04de3d3a1c8f56d6d75b810',
  label: 'Kotoba-Whisper v2.2（日本語向け・大きめ）', dtype:'q4f16',
  files: {
    'config.json':1448,'generation_config.json':3898,'preprocessor_config.json':316,
    'tokenizer.json':3930645,'tokenizer_config.json':2117,
    'onnx/encoder_model_q4f16.onnx':369954722,
    'onnx/decoder_model_merged_q4f16.onnx':163693860,
  },
};
export const MODELS=Object.freeze(Object.fromEntries(Object.entries({tiny,base,small,kotoba,reazon,basegap}).map(([key,m])=>[key,
    Object.freeze({...m,files:Object.freeze(m.files), bytes:Object.values(m.files).reduce((a,b)=>a+b,0)})])));
export const MODEL_CACHE='silencecut-asr-models-v1';
export const modelURL=(m,file)=>ROOT+m.id+'/resolve/'+m.revision+'/'+file;
export const ASR_RUNTIME_ASSETS=[
 './asr.mjs','./asr-models.mjs','./asr-worker.mjs','./asr-two-pass.mjs','./small-cpu.mjs',
 './vendor-small/small-cpu.mjs','./vendor-small/small-cpu.wasm',
 './reazon-cpu.mjs','./reazon-time.mjs',
 './vendor-asr/transformers.min.mjs','./vendor-asr/ort.bundle.min.mjs','./vendor-asr/ort-wasm-simd-threaded.jsep.mjs','./vendor-asr/ort-wasm-simd-threaded.jsep.wasm',
];
