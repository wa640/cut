#include "whisper.h"
#include <string>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstddef>
#include <emscripten/emscripten.h>
static whisper_context* ctx = nullptr;
static std::string answer;
static void qstr(std::string& out,const std::string& s) {
 out+='"';
 for(unsigned char c:s){
  if(c=='"'||c=='\\'){out+='\\';out+=c;}
  else if(c<32){const char *h="0123456789abcdef";out+="\\u00";out+=h[c>>4];out+=h[c&15];}
  else out+=c;
 }
 out+='"';
}
extern "C" {
EMSCRIPTEN_KEEPALIVE int sc_load(void *buffer, size_t length) {
 if(ctx)whisper_free(ctx);ctx=nullptr;
 auto p=whisper_context_default_params();
 p.use_gpu=false;p.flash_attn=true;p.dtw_token_timestamps=false;
 ctx=whisper_init_from_buffer_with_params(buffer,length,p);
 if(!ctx)return 1;
 return whisper_is_multilingual(ctx)?0:2;
}
EMSCRIPTEN_KEEPALIVE void sc_close() {if(ctx){whisper_free(ctx);ctx=nullptr;}answer.clear();}
EMSCRIPTEN_KEEPALIVE const char * sc_run(const float* pcm,int count,int tokens){
 if(!ctx||count<1||count>480000)return nullptr;
 auto p=whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
 p.n_threads=1;p.language="ja";p.translate=false;p.detect_language=false;
 p.no_context=true;p.token_timestamps=true;
 p.print_progress=false;p.print_realtime=false;p.print_timestamps=false;p.print_special=false;
 p.max_tokens=tokens;p.temperature=0;p.temperature_inc=.4f;
 p.greedy.best_of=1;p.suppress_blank=true;p.suppress_nst=true;
 // Keep only the context required by this call, plus about 1.3s of padding.
 p.audio_ctx=std::min(1500,std::max(128,((count+319)/320+64+31)/32*32));
 if(whisper_full(ctx,p,pcm,count))return nullptr;
 std::string text,words="[";
 bool first=true;const int n=whisper_full_n_segments(ctx);
 for(int i=0;i<n;i++){
  text+=whisper_full_get_segment_text(ctx,i);
  const auto l=whisper_full_get_segment_t0(ctx,i),r=whisper_full_get_segment_t1(ctx,i);
  std::string carry;
  int64_t left=-1,right=-1;float prob=0;
  auto flush=[&](){
   if(carry.empty())return;
   int need=0;
   for(unsigned char c:carry){
    if(need){if((c&0xc0)!=0x80){need=-1;break;}need--;}
    else if(c<0x80)continue;
    else if((c&0xe0)==0xc0)need=1;
    else if((c&0xf0)==0xe0)need=2;
    else if((c&0xf8)==0xf0)need=3;
    else{need=-1;break;}
   }
   if(need!=0)return;
   if(!first)words+=',';first=false;
   words+="{\"text\":";qstr(words,carry);
   words+=",\"l\":"+std::to_string(left>=0?left:l)+",\"r\":"+std::to_string(right>=0?right:r)+
     ",\"p\":"+std::to_string(std::isfinite(prob)?prob:0)+",\"timed\":"+(left>=0&&right>left?"true":"false")+"}";
   carry.clear();left=right=-1;prob=0;
  };
  for(int j=0;j<whisper_full_n_tokens(ctx,i);j++){
   if(whisper_full_get_token_id(ctx,i,j)>=whisper_token_eot(ctx))continue;
   const auto t=whisper_full_get_token_data(ctx,i,j);
   if(carry.empty()){left=t.t0;prob=t.p;}
   right=t.t1;carry+=whisper_full_get_token_text(ctx,i,j);flush();
  }
 }
 answer="{\"text\":";qstr(answer,text);answer+=",\"words\":"+words+"]}";
 return answer.c_str();
}
}
