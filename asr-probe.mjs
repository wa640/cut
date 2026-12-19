// ONNX Runtime's actual WebAssembly.Memory at view creation and each resize.
// This is linear memory capacity, NOT the browser process resident size.
let bytes=null,emit=null;
function sample(){
 let jsHeapBytes=null;
 try{const v=globalThis.performance?.memory?.usedJSHeapSize;if(Number.isSafeInteger(v)&&v>=0)jsHeapBytes=v;}catch{}
 return {wasmBytes:bytes,jsHeapBytes};
}
globalThis.__silencecutV4WasmBytes=n=>{
 if(!Number.isSafeInteger(n)||n<0||n===bytes)return;
 bytes=n;try{emit?.(sample());}catch{}
};
export async function withWasmProbe(report,fn){
 emit=report;
 try{report(sample());return await fn();}
 finally{try{report(sample());}finally{emit=null;}}
}
