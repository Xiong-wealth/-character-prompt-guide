/* ===== 人物特征点阵图（并入角色提示词引导器，IIFE 隔离 + #viewDot 样式作用域） ===== */
(function(){
  var host=document.getElementById("viewDot");
  var tpl=document.getElementById("dmMarkup");
  if(host && tpl){ host.innerHTML = tpl.innerHTML; }
  (function(){

"use strict";
/* ============================ 数据定义 ============================ */

var MEDIUM = {
  "cn-live":"电影级真人质感，实拍感，细腻真实的皮肤纹理与完整角色妆发，自然体积层次，五官和衣装清晰，克制胶片质感",
  "cn-3d":"3D半写实国漫，虚幻5引擎，超写实 CG，超精细材质",
  "cn-anime":"国创二次元，赛璐璐上色，清晰描线，通透渐层光影，柔和低饱和",
  "jp-live":"韩剧电影质感，冷调柔光，柔和磨皮但保留皮肤纹理，五官与衣装清晰，高级色彩分级",
  "jp-live2":"日剧自然光美学，低对比柔调，细胶片颗粒",
  "jp-3d":"韩式 3D 写实 CG，半写实角色，皮肤次表面散射，柔和高光，干净轮廓",
  "jp-anime":"日系二次元，赛璐璐动画风，干净线稿，通透高光，柔和高饱和",
  "jp-anime2":"韩漫厚涂二次元，细腻光影，柔化轮廓",
  "us-live":"好莱坞电影质感，高动态范围，干净柔和塑形光，细腻真实皮肤质感，完整角色妆发，克制胶片质感",
  "us-3d":"欧美 3D 动画电影质感，有辨识度的面部体块与比例，皮肤次表面散射，柔和体积光，电影级打光",
  "us-anime":"欧美漫画风二次元，硬朗线稿，厚涂质感，强对比色彩",
  "ink":"精细工笔人物、流畅细线、层层设色、雅致低饱和配色、清晰衣纹与织物纹样、东方绘画气韵",
  "half":"半写实角色插画、自然结构、细腻数字绘画、柔和笔触、分层色阶、精致材质描绘",
  "us-cartoon":"欧美动画角色设计、大胆形体概括、清晰的鼻梁与下颌结构、厚涂明暗、夸张但协调的比例",
  "idol3d":"high-end 3D CG character render, cinematic game-quality rendering, clearly a rendered CG character not a photograph"
};

var OPTIONS = [
  {id:"medium", label:"媒介 / 渲染风格", list:[
    ["cn-live","国内华语 · 真人影视"],["cn-3d","国内华语 · 3D 国漫"],["cn-anime","国内华语 · 二次元"],
    ["jp-live","日韩 · 真人影视"],["jp-live2","日韩 · 真人影视（日剧变体）"],["jp-3d","日韩 · 3D 动画"],
    ["jp-anime","日韩 · 二次元"],["jp-anime2","日韩 · 二次元（韩漫变体）"],
    ["us-live","欧美 · 真人影视"],["us-3d","欧美 · 3D 动画"],["us-anime","欧美 · 二次元"],
    ["ink","国风工笔"],["half","半写实插画"],["us-cartoon","美式动画"],["idol3d","3D 漫剧 / 偶像级 CG"]]},
  {id:"region", label:"地域市场", list:[["国内华语","国内华语"],["日韩","日韩"],["欧美","欧美"]]},
  {id:"direction", label:"面部结构方向", list:[
    ["","未指定（按参数自由设计）"],["清冷克制","清冷、克制"],["温润亲和","温润、亲和"],["浓颜明艳","浓颜、明艳"],["淡颜清透","淡颜、清透"],["英气凌厉","英气、凌厉"],["灵动明快","灵动、明快"]]},
  {id:"contrast", label:"五官浓淡 CONTRAST", list:[["淡颜清透","淡颜清透"],["浓颜浓郁","浓颜浓郁"]]},
  {id:"profile", label:"神态 PROFILE", list:[["温和清爽","温和清爽"],["从容冷峻","从容冷峻"],["明媚灵动","明媚灵动"]]},
  {id:"stance", label:"角色立场", list:[["正派","正派"],["亦正亦邪","亦正亦邪"],["反派","反派"]]},
  {id:"tone", label:"叙事基调", list:[["现实","现实"],["喜剧","喜剧"],["悲剧","悲剧"],["魔幻","魔幻"]]},
  {id:"drama", label:"剧种 / 作品类型", list:[["真人影视","真人影视"],["3D 动画","3D 动画"],["二次元","二次元"],["漫剧","漫剧"],["游戏角色","游戏角色"]]},
  {id:"role", label:"角色定位", list:[["主角 / hero","主角 / hero"],["配角 / npc","配角 / npc"],["对手 / enemy","对手 / enemy"],["Boss","Boss"],["怪物 / monster","怪物 / monster"]]},
  {id:"gender", label:"性别表现", list:[["成年女性","成年女性"],["成年男性","成年男性"],["未指定","未指定"]]},
  {id:"age", label:"年龄感", list:[["青年成年","青年成年"],["成熟成年","成熟成年"],["少年 / 少女","少年 / 少女"],["年长","年长"],["儿童","儿童"]]},
  {id:"optics", label:"光学分支", list:[["CLEAN","CLEAN 默认（含背光护栏）"],["DREAM","DREAM 梦幻光晕"]]}
];

var TOPICS = ["东方玄幻美学","东方玄幻幻想美学","东方古典宫廷美学","华贵绮丽美学","东方武侠美学","写意江湖美学","历史正剧质感美学","民国旧梦美学","老上海电影美学","柔甜少女美学","都会甜宠美学","华贵都会美学","锋锐都市美学","冷艳复仇美学","冷峻悬疑美学","暗调黑色美学","冷调精英美学","都会干练美学","青春明亮美学","年代烟火美学","硬科幻未来美学","废土末世美学","诡谲暗黑美学","太空史诗美学","赛博朋克未来美学","黑色电影悬疑美学","韩式冷调复仇美学","日剧自然光美学"];

/* 参数：id / 名称 / 分组 / 锚点[视图,点id] / 低档词 / 高档词 / 来源 / 特殊中档词 */
var P = [
  /* ── 头部骨相 9 ── */
  ["cranium","颅顶高度","bone",["face","top"],"偏低","饱满高挺","角色三视图《顶级骨相》",""],
  ["forehead","额部宽度","bone",["face","templeL"],"收窄","宽阔","face-design §二.2",""],
  ["faceRatio","脸部长宽比","bone",["face","chin"],"偏短宽","修长偏长","face-design §二.1",""],
  ["cheek","颧点宽度","bone",["face","cheekL"],"收敛","宽阔起伏明确","casting-variation 面容六组",""],
  ["faceDepth","面部折叠度","bone",["profile","browBone"],"较低、正面平展","较高、侧面纵深明显","角色三视图《顶级骨相》",""],
  ["jaw","下颌角宽度","bone",["face","jawL"],"内收","外扩转角清晰","face-design §二.2",""],
  ["chinW","下巴宽度","bone",["face","chinL"],"偏窄","较宽偏方","casting-variation 面容六组",""],
  ["chinL","下巴长度","bone",["face","chin"],"偏短","偏长、下庭略长于中庭","face-design §二.1",""],
  ["cheekSoft","面颊软组织","bone",["face","cheekL"],"清瘦","有柔和体积","face-design §二.2",""],
  /* ── 五官布局 19 ── */
  ["browEye","眉眼距","feat",["face","browInL"],"较近","较开舒展","face-design §二.3",""],
  ["browPeak","眉峰位置","feat",["face","browPeakL"],"偏内","偏外","角色三视图《五官精致度》",""],
  ["browDensity","眉浓淡","feat",["face","browPeakL"],"疏淡","浓密","casting-variation 眉部结构",""],
  ["browAngle","眉走向","feat",["face","browOutL"],"平缓","上挑","casting-variation 眉部结构",""],
  ["eyeGap","眼间距","feat",["face","eyeInL"],"偏近、窄于一鼻宽","偏开、宽于一鼻宽","角色三视图 / face-design","眼距约一鼻宽"],
  ["eyeLen","眼裂长度","feat",["face","eyeOutL"],"偏短圆","横长","casting-variation 眼部结构",""],
  ["eyeH","眼裂高度","feat",["face","eyeUpL"],"偏窄","偏开阔","casting-variation 眼部结构",""],
  ["eyeTail","眼尾走向","feat",["face","eyeOutL"],"略下垂","明显上扬","face-design §四",""],
  ["lidFold","上睑褶皱","feat",["face","lidFoldL"],"浅近无","深且明确","顶级建模脸 CUSTOM_FACE",""],
  ["noseRoot","鼻根高度","feat",["face","noseRoot"],"低平","高","casting-variation 鼻部结构",""],
  ["noseBridge","鼻梁凸度","feat",["profile","noseBridgePt"],"平直略凹","高而微凸","顶级建模脸 CUSTOM_FACE",""],
  ["noseLen","鼻长","feat",["face","noseTip"],"偏短","偏长","角色三视图《面部比例》",""],
  ["noseW","鼻翼宽度","feat",["face","noseWingL"],"细窄","略宽","face-design §二.4",""],
  ["noseTip","鼻尖投影","feat",["profile","noseTipSide"],"圆钝内收","前挺明确","casting-variation 鼻部结构",""],
  ["philtrum","人中长度","feat",["face","philtrumPt"],"偏短","偏长","角色三视图《面部比例》",""],
  ["mouthW","口裂宽度","feat",["face","mouthL"],"偏窄","偏宽","casting-variation 唇口结构",""],
  ["upperLip","上唇厚度","feat",["face","lipTopC"],"偏薄","偏厚","顶级建模脸 CUSTOM_FACE",""],
  ["lowerLip","下唇厚度","feat",["face","lipBotC"],"偏薄","偏厚","顶级建模脸 CUSTOM_FACE",""],
  ["mouthCorner","嘴角常态","feat",["face","mouthL"],"略下垂","略上扬","face-design §二.5",""],
  /* ── 体型姿态 8 ── */
  ["headBody","头身比","body",["body","headTop"],"偏矮紧凑","修长","AI 选角导演 §六","约 7 头身"],
  ["shoulder","肩宽","body",["body","shoulderL"],"偏窄","宽阔","AI 选角导演 §六",""],
  ["neck","颈长","body",["body","neckL"],"偏短","修长","2D手绘风短片 §5.2",""],
  ["torso","躯干长","body",["body","waistL"],"偏短","偏长","角色三视图《身材比例》",""],
  ["leg","腿长","body",["body","kneeL"],"偏短","显著修长","角色三视图《身材比例》",""],
  ["limb","四肢粗细","body",["body","elbowL"],"纤细","结实","2D手绘风短片 §5.2",""],
  ["weight","重心偏移","body",["body","hipC"],"居中稳定","明显偏向一侧","角色三视图《微动作》",""],
  ["shoulderSlope","肩线斜度","body",["body","shoulderL"],"平直方正","明显下滑","AI 选角导演 校准表",""],
  /* ── 妆发轮廓 4 ── */
  ["hairVol","发顶体积","look",["face","top"],"贴头皮","蓬松高耸","casting-variation 造型五组",""],
  ["hairSide","鬓侧体积","look",["face","earL"],"收紧","外扩有量","casting-variation 造型五组",""],
  ["bang","刘海覆盖","look",["face","hairlineC"],"露出额头","遮至眉上","角色三视图《五官精致度》",""],
  ["outfitVol","服装廓形体积","look",["body","chestL"],"贴身利落","宽松有体积","casting-variation 造型五组",""]
];

var GROUPS = [
  ["bone","① 头部骨相 / 脸型（9）"],
  ["feat","② 五官布局（19）"],
  ["body","③ 体型与姿态（8）"],
  ["look","④ 妆发与外轮廓（4）"]
];

/* 预设：face-design 六方向 + 顶级建模脸 FACE 预设，只给关键项，其余保持 0 */
var PRESETS = {
  "清冷、克制（face-design）":{cranium:1,forehead:0,faceRatio:1,cheek:-1,faceDepth:1,jaw:-1,chinW:-1,chinL:1,cheekSoft:-1,browEye:1,browAngle:0,eyeGap:0,eyeLen:1,eyeH:-1,eyeTail:1,lidFold:0,noseBridge:1,noseW:-1,upperLip:-1,lowerLip:0,mouthCorner:0},
  "温润、亲和（face-design）":{cranium:0,forehead:1,faceRatio:-1,cheek:0,faceDepth:-1,jaw:0,chinW:1,chinL:-1,cheekSoft:2,browEye:0,browAngle:-1,eyeGap:1,eyeLen:-1,eyeH:1,eyeTail:-1,lidFold:-1,noseBridge:-1,noseW:1,upperLip:1,lowerLip:1,mouthCorner:1},
  "浓颜、明艳（face-design）":{cranium:0,forehead:0,faceRatio:0,cheek:1,faceDepth:2,jaw:0,chinW:0,chinL:0,cheekSoft:1,browEye:-1,browDensity:2,browAngle:1,eyeGap:-1,eyeLen:1,eyeH:2,eyeTail:1,lidFold:2,noseRoot:2,noseBridge:2,noseW:1,upperLip:1,lowerLip:2,mouthW:1},
  "淡颜、清透（face-design）":{cranium:1,forehead:0,faceRatio:1,cheek:-1,faceDepth:-1,jaw:-1,chinW:-1,chinL:0,cheekSoft:-1,browEye:1,browDensity:-2,browAngle:-1,eyeGap:1,eyeLen:1,eyeH:-1,eyeTail:0,lidFold:-1,noseRoot:-1,noseBridge:0,noseW:-1,upperLip:-1,lowerLip:0,mouthW:-1},
  "英气、凌厉（face-design）":{cranium:0,forehead:1,faceRatio:1,cheek:1,faceDepth:2,jaw:2,chinW:1,chinL:1,cheekSoft:-1,browEye:-1,browDensity:1,browAngle:2,eyeGap:-1,eyeLen:2,eyeH:-1,eyeTail:2,lidFold:1,noseRoot:1,noseBridge:2,noseW:0,upperLip:-1,lowerLip:0,mouthCorner:-1},
  "灵动、明快（face-design）":{cranium:1,forehead:0,faceRatio:-1,cheek:0,faceDepth:0,jaw:-1,chinW:0,chinL:-1,cheekSoft:1,browEye:0,browPeak:1,browAngle:1,eyeGap:0,eyeLen:0,eyeH:2,eyeTail:1,lidFold:1,noseRoot:-1,noseBridge:-1,noseW:0,upperLip:0,lowerLip:1,mouthCorner:2},
  "FACE_EA_SHARP 冷锐精雕":{cranium:1,forehead:0,faceRatio:1,cheek:1,faceDepth:2,jaw:1,chinW:0,chinL:0,cheekSoft:-1,browEye:-1,browDensity:1,browAngle:1,eyeGap:-1,eyeLen:2,eyeH:0,eyeTail:2,lidFold:2,noseRoot:2,noseBridge:2,noseW:-1,upperLip:-1,lowerLip:1},
  "FACE_EA_CLEAR 清俊明亮":{cranium:1,forehead:1,faceRatio:0,cheek:0,faceDepth:0,jaw:-1,chinW:0,chinL:0,cheekSoft:1,browEye:1,browDensity:-1,browAngle:-1,eyeGap:1,eyeLen:1,eyeH:0,eyeTail:0,lidFold:0,noseRoot:0,noseBridge:-1,noseW:0,upperLip:0,lowerLip:1},
  "FACE_HEART 幼态心形":{cranium:1,forehead:1,faceRatio:-1,cheek:1,faceDepth:-1,jaw:-2,chinW:-1,chinL:-1,cheekSoft:2,browEye:1,browAngle:-1,eyeGap:0,eyeLen:0,eyeH:2,eyeTail:0,lidFold:-1,noseRoot:-1,noseBridge:-1,noseW:-1,upperLip:1,lowerLip:1},
  "FACE_DIAMOND 精致菱形":{cranium:1,forehead:-1,faceRatio:1,cheek:2,faceDepth:1,jaw:-1,chinW:-1,chinL:1,cheekSoft:0,browEye:0,browAngle:1,eyeGap:0,eyeLen:1,eyeH:-1,eyeTail:-1,lidFold:0,noseRoot:0,noseBridge:1,noseW:-1,upperLip:0,lowerLip:1},
  "AI 选角导演 · 霸总 8.5 头身":{cranium:1,forehead:0,faceRatio:1,cheek:0,faceDepth:2,jaw:1,chinW:0,chinL:1,cheekSoft:-1,browEye:-1,browDensity:1,browAngle:1,eyeGap:-1,eyeLen:1,eyeH:-1,eyeTail:1,noseRoot:1,noseBridge:2,noseW:-1,headBody:2,shoulder:2,neck:1,torso:1,leg:2,limb:-1,shoulderSlope:1,outfitVol:2},
  "AI 选角导演 · 反派不优化":{cranium:-1,forehead:1,faceRatio:-1,cheek:1,faceDepth:0,jaw:1,chinW:1,chinL:0,cheekSoft:0,browEye:-1,browDensity:1,browAngle:0,eyeGap:1,eyeLen:-1,eyeH:-1,eyeTail:-1,noseRoot:-1,noseBridge:-1,noseW:1,upperLip:-1,lowerLip:0,mouthCorner:-1,headBody:-2,shoulder:0,neck:-1,torso:1,leg:-2,limb:1,shoulderSlope:0,outfitVol:-1}
};

/* ============================ 状态 ============================ */
var S={}, OPT={}, TOPIC=[], SHOW={points:true,lines:true,labels:false,grid:true,anchors:true}, HL=null, MODE="full", IO_MSG="";
P.forEach(function(p){S[p[0]]=0;});
OPTIONS.forEach(function(o){OPT[o.id]=o.list[0][0];});
OPT.direction=""; OPT.contrast="淡颜清透"; OPT.profile="温和清爽"; OPT.stance="正派"; OPT.tone="现实"; OPT.drama="真人影视"; OPT.role="主角 / hero"; OPT.gender="未指定"; OPT.age="青年成年"; OPT.optics="CLEAN";
var PMAP={};P.forEach(function(p){PMAP[p[0]]=p;});

/* ============================ 档位文案 ============================ */
function phrase(p,v){
  if(v===0) return p[7] || (p[1]+"适中");
  var lo=p[4], hi=p[5];
  if(v===-2) return p[1]+"明显"+lo;
  if(v===-1) return p[1]+"略"+lo;
  if(v===1)  return p[1]+"略"+hi;
  return p[1]+"明显"+hi;
}
function vName(v){return ["−2 明显低","−1 略低","0 适中","+1 略高","+2 明显高"][v+2];}
function v(id){return S[id]||0;}

/* ============================ 几何：面部正面 ============================ */
function facePoints(){
  var q={}, c=100;
  var cr=v("cranium"),fw=v("forehead"),fr=v("faceRatio"),ck=v("cheek"),jw=v("jaw"),
      cw=v("chinW"),cl=v("chinL"),cs=v("cheekSoft"),hv=v("hairVol"),hs=v("hairSide"),bang=v("bang");
  var be=v("browEye"),bp=v("browPeak"),bd=v("browDensity"),ba=v("browAngle");
  var eg=v("eyeGap"),el=v("eyeLen"),eh=v("eyeH"),et=v("eyeTail"),lf=v("lidFold");
  var nr=v("noseRoot"),nb=v("noseBridge"),nl=v("noseLen"),nw=v("noseW"),nt=v("noseTip"),ph=v("philtrum");
  var mw=v("mouthW"),ul=v("upperLip"),ll=v("lowerLip"),mc=v("mouthCorner");
  var fy=fr*4;
  q.top={x:c,y:16-cr*5-hv*3};
  q.hairlineC={x:c,y:46-cr*3+bang*4};
  q.hairlineL={x:c-(44+fw*4),y:50-cr*3+bang*3};
  q.hairlineR={x:c+(44+fw*4),y:50-cr*3+bang*3};
  q.templeL={x:c-(50+fw*5),y:72-fr*2};
  q.templeR={x:c+(50+fw*5),y:72-fr*2};
  q.earL={x:c-(60+fw*3+hs*4),y:124};
  q.earR={x:c+(60+fw*3+hs*4),y:124};
  q.cheekL={x:c-(54+ck*5+cs*2),y:130};
  q.cheekR={x:c+(54+ck*5+cs*2),y:130};
  q.jawL={x:c-(42+jw*5),y:180+fy};
  q.jawR={x:c+(42+jw*5),y:180+fy};
  q.chinL={x:c-(16+cw*4),y:214+cl*5+fy};
  q.chinR={x:c+(16+cw*4),y:214+cl*5+fy};
  q.chin={x:c,y:222+cl*7+fy};
  var inX=9+eg*3, ex=inX+26+el*5;
  var browY=100-be*5-bd*0.5;
  q.browInL={x:c-inX,y:browY}; q.browInR={x:c+inX,y:browY};
  q.browPeakL={x:c-(30+bp*5),y:94-be*5-ba*3}; q.browPeakR={x:c+(30+bp*5),y:94-be*5-ba*3};
  q.browOutL={x:c-(46+el*2),y:102-be*5+ba*3}; q.browOutR={x:c+(46+el*2),y:102-be*5+ba*3};
  var eyeY=118;
  q.eyeInL={x:c-inX,y:eyeY}; q.eyeInR={x:c+inX,y:eyeY};
  q.eyeOutL={x:c-ex,y:eyeY+et*4}; q.eyeOutR={x:c+ex,y:eyeY+et*4};
  q.eyeUpL={x:c-(inX+ex)/2,y:eyeY-7-eh*3}; q.eyeUpR={x:c+(inX+ex)/2,y:eyeY-7-eh*3};
  q.eyeDnL={x:c-(inX+ex)/2,y:eyeY+5+eh*2}; q.eyeDnR={x:c+(inX+ex)/2,y:eyeY+5+eh*2};
  q.lidFoldL={x:c-(inX+ex)/2,y:eyeY-3-lf*2}; q.lidFoldR={x:c+(inX+ex)/2,y:eyeY-3-lf*2};
  q.noseRoot={x:c,y:110+nr*2};
  q.noseMid={x:c,y:142+nl*4};
  q.noseTip={x:c,y:166+nl*7+nt*2};
  q.noseWingL={x:c-(11+nw*4),y:166+nl*7}; q.noseWingR={x:c+(11+nw*4),y:166+nl*7};
  var my=192+nl*5+ph*4;
  q.philtrumPt={x:c,y:my-10};
  q.mouthL={x:c-(19+mw*5),y:my+mc*3}; q.mouthR={x:c+(19+mw*5),y:my+mc*3};
  q.lipTopC={x:c,y:my-3-ul*3};
  q.lipBotC={x:c,y:my+7+ll*3};
  q.lipPeakL={x:c-9,y:my-4-ul*2}; q.lipPeakR={x:c+9,y:my-4-ul*2};
  return q;
}
var E_FACE=[
  ["top","hairlineL","ln-outline"],["hairlineL","hairlineC","ln-detail"],["hairlineC","hairlineR","ln-detail"],["hairlineR","top","ln-outline"],
  ["hairlineL","templeL","ln-outline"],["templeL","cheekL","ln-outline"],["cheekL","jawL","ln-outline"],["jawL","chinL","ln-outline"],["chinL","chin","ln-outline"],
  ["chin","chinR","ln-outline"],["chinR","jawR","ln-outline"],["jawR","cheekR","ln-outline"],["cheekR","templeR","ln-outline"],["templeR","hairlineR","ln-outline"],
  ["templeL","earL","ln-detail"],["earL","jawL","ln-detail"],["templeR","earR","ln-detail"],["earR","jawR","ln-detail"],
  ["browInL","browPeakL","ln-feature"],["browPeakL","browOutL","ln-feature"],["browInR","browPeakR","ln-feature"],["browPeakR","browOutR","ln-feature"],
  ["eyeInL","eyeUpL","ln-feature"],["eyeUpL","eyeOutL","ln-feature"],["eyeOutL","eyeDnL","ln-feature"],["eyeDnL","eyeInL","ln-feature"],
  ["eyeInR","eyeUpR","ln-feature"],["eyeUpR","eyeOutR","ln-feature"],["eyeOutR","eyeDnR","ln-feature"],["eyeDnR","eyeInR","ln-feature"],
  ["lidFoldL","lidFoldR","ln-detail"],
  ["noseRoot","noseMid","ln-feature"],["noseMid","noseTip","ln-feature"],["noseWingL","noseTip","ln-feature"],["noseTip","noseWingR","ln-feature"],
  ["mouthL","lipPeakL","ln-feature"],["lipPeakL","lipTopC","ln-feature"],["lipTopC","lipPeakR","ln-feature"],["lipPeakR","mouthR","ln-feature"],
  ["mouthL","lipBotC","ln-feature"],["lipBotC","mouthR","ln-feature"],
  ["philtrumPt","lipTopC","ln-detail"],
  ["top","hairlineC","ln-axis"],["hairlineC","noseRoot","ln-axis"],["noseRoot","noseMid","ln-axis"],["noseMid","noseTip","ln-axis"],["noseTip","philtrumPt","ln-axis"],["philtrumPt","lipBotC","ln-axis"],["lipBotC","chin","ln-axis"]
];

/* ============================ 几何：头部侧面 ============================ */
function profilePoints(){
  var q={};
  var fd=v("faceDepth"),nb=v("noseBridge"),nt=v("noseTip"),nl=v("noseLen"),cl=v("chinL"),jw=v("jaw"),cr=v("cranium"),fw=v("forehead");
  q.craniumTop={x:76,y:16-cr*5};
  q.craniumBack={x:26+fd*2,y:62};
  q.ear={x:48,y:120};
  q.forehead={x:108+fd*4,y:48-fw*2};
  q.browBone={x:114+fd*5+nb*2,y:90};
  q.noseRootP={x:110+fd*3,y:102};
  q.noseBridgePt={x:118+fd*4+nb*6,y:124};
  q.noseTipSide={x:128+fd*5+nb*7+nt*4,y:146+nl*3};
  q.noseBase={x:110+fd*3,y:154+nl*3};
  q.philtrumSide={x:116+fd*2,y:164+nl*3};
  q.upperLipSide={x:120+fd*2,y:170+nl*3};
  q.mouthSide={x:113+fd*2,y:175+nl*3};
  q.lowerLipSide={x:118+fd*2,y:181+nl*3};
  q.chinFront={x:116+fd*3+cl*2,y:190+nl*3};
  q.chinBottom={x:98,y:196+nl*3};
  q.jawAngle={x:54+jw*3,y:176};
  q.neckFront={x:96,y:210};
  q.neckBack={x:52,y:210};
  return q;
}
var E_PROFILE=[
  ["craniumTop","forehead","ln-outline"],["forehead","browBone","ln-outline"],["browBone","noseRootP","ln-outline"],
  ["noseRootP","noseBridgePt","ln-feature"],["noseBridgePt","noseTipSide","ln-feature"],["noseTipSide","noseBase","ln-feature"],
  ["noseBase","philtrumSide","ln-outline"],["philtrumSide","upperLipSide","ln-feature"],["upperLipSide","mouthSide","ln-feature"],
  ["mouthSide","lowerLipSide","ln-feature"],["lowerLipSide","chinFront","ln-outline"],["chinFront","chinBottom","ln-outline"],
  ["chinBottom","jawAngle","ln-outline"],["jawAngle","ear","ln-detail"],["ear","craniumBack","ln-outline"],["craniumBack","craniumTop","ln-outline"],
  ["noseRootP","noseBridgePt","ln-axis"],["browBone","cheekLine","ln-detail"],
  ["jawAngle","neckBack","ln-detail"],["chinBottom","neckFront","ln-detail"],["neckBack","neckFront","ln-axis"]
];
/* 补一个侧颧点 */
function profilePointsFinal(){
  var q=profilePoints();
  q.cheekLine={x:96+v("faceDepth")*4,y:126};
  return q;
}

/* ============================ 几何：全身 ============================ */
function bodyPoints(){
  var q={},c=100;
  var ratio=5+(v("headBody")+2)*1;            /* 5 ~ 9 头身 */
  var hh=380/ratio;                            /* 头高 */
  var hw=hh*0.36;                              /* 头半宽 */
  var headTopY=8;
  var chinY=headTopY+hh;
  var neckLen=10+v("neck")*4;
  var shoulderY=chinY+neckLen;
  var shW=hh*(0.78+v("shoulder")*0.10);       /* 肩半宽 */
  var outfit=v("outfitVol")*2.2;
  var torsoBase=(390-shoulderY)*(0.44+v("torso")*0.03-v("leg")*0.02);
  var hipY=Math.min(330,shoulderY+torsoBase);
  var legLen=390-hipY;
  var waistW=shW*0.62+outfit*0.5, hipW=shW*0.76+outfit*0.6, chestW=shW*0.92+outfit;
  var slope=v("shoulderSlope")*3;
  var shift=v("weight")*3;
  var limb=v("limb")*1.6;
  q.headTop={x:c,y:headTopY};
  q.headL={x:c-hw,y:headTopY+hh*0.45}; q.headR={x:c+hw,y:headTopY+hh*0.45};
  q.chin={x:c,y:chinY};
  q.neckL={x:c-hw*0.36,y:chinY+neckLen*0.6}; q.neckR={x:c+hw*0.36,y:chinY+neckLen*0.6};
  q.shoulderL={x:c-shW,y:shoulderY+slope}; q.shoulderR={x:c+shW,y:shoulderY-slope};
  q.chestL={x:c-chestW,y:shoulderY+torsoBase*0.30}; q.chestR={x:c+chestW,y:shoulderY+torsoBase*0.30};
  q.waistL={x:c-waistW+shift*0.3,y:shoulderY+torsoBase*0.68}; q.waistR={x:c+waistW+shift*0.3,y:shoulderY+torsoBase*0.68};
  q.hipL={x:c-hipW+shift*0.6,y:hipY}; q.hipR={x:c+hipW+shift*0.6,y:hipY};
  q.hipC={x:c+shift*0.6,y:hipY};
  q.elbowL={x:c-shW-7-limb,y:shoulderY+torsoBase*0.55}; q.elbowR={x:c+shW+7+limb,y:shoulderY+torsoBase*0.55};
  q.wristL={x:c-shW-9-limb,y:shoulderY+torsoBase*0.95}; q.wristR={x:c+shW+9+limb,y:shoulderY+torsoBase*0.95};
  q.handL={x:c-shW-9-limb,y:shoulderY+torsoBase*1.08}; q.handR={x:c+shW+9+limb,y:shoulderY+torsoBase*1.08};
  q.kneeL={x:c-hipW*0.62+shift*0.3,y:hipY+legLen*0.52}; q.kneeR={x:c+hipW*0.62+shift*0.3,y:hipY+legLen*0.52};
  q.ankleL={x:c-hipW*0.56+shift*0.15,y:386}; q.ankleR={x:c+hipW*0.56+shift*0.15,y:386};
  q.toeL={x:c-hipW*0.56+shift*0.15+8,y:390}; q.toeR={x:c+hipW*0.56+shift*0.15+8,y:390};
  q.sternum={x:c,y:shoulderY+torsoBase*0.30};
  q.navel={x:c+shift*0.2,y:shoulderY+torsoBase*0.68};
  /* 四肢粗细：内外双线端点 */
  q.armLO={x:q.elbowL.x-3-limb,y:q.elbowL.y}; q.armLI={x:q.elbowL.x+3+limb,y:q.elbowL.y};
  q.armRO={x:q.elbowR.x+3+limb,y:q.elbowR.y}; q.armRI={x:q.elbowR.x-3-limb,y:q.elbowR.y};
  q.legLO={x:q.kneeL.x-3-limb,y:q.kneeL.y}; q.legLI={x:q.kneeL.x+3+limb,y:q.kneeL.y};
  q.legRO={x:q.kneeR.x+3+limb,y:q.kneeR.y}; q.legRI={x:q.kneeR.x-3-limb,y:q.kneeR.y};
  return q;
}
var E_BODY=[
  ["headTop","headL","ln-outline"],["headL","chin","ln-outline"],["chin","headR","ln-outline"],["headR","headTop","ln-outline"],
  ["headL","neckL","ln-outline"],["headR","neckR","ln-outline"],
  ["neckL","shoulderL","ln-outline"],["neckR","shoulderR","ln-outline"],
  ["shoulderL","chestL","ln-outline"],["chestL","waistL","ln-outline"],["waistL","hipL","ln-outline"],
  ["shoulderR","chestR","ln-outline"],["chestR","waistR","ln-outline"],["waistR","hipR","ln-outline"],
  ["hipL","hipR","ln-detail"],["shoulderL","sternum","ln-detail"],["shoulderR","sternum","ln-detail"],
  ["shoulderL","elbowL","ln-feature"],["elbowL","wristL","ln-feature"],["wristL","handL","ln-feature"],
  ["shoulderR","elbowR","ln-feature"],["elbowR","wristR","ln-feature"],["wristR","handR","ln-feature"],
  ["shoulderL","armLO","ln-detail"],["armLO","wristL","ln-detail"],["shoulderL","armLI","ln-detail"],["armLI","wristL","ln-detail"],
  ["shoulderR","armRO","ln-detail"],["armRO","wristR","ln-detail"],["shoulderR","armRI","ln-detail"],["armRI","wristR","ln-detail"],
  ["hipL","kneeL","ln-feature"],["kneeL","ankleL","ln-feature"],["ankleL","toeL","ln-feature"],
  ["hipR","kneeR","ln-feature"],["kneeR","ankleR","ln-feature"],["ankleR","toeR","ln-feature"],
  ["hipL","legLO","ln-detail"],["legLO","ankleL","ln-detail"],["hipL","legLI","ln-detail"],["legLI","ankleL","ln-detail"],
  ["hipR","legRO","ln-detail"],["legRO","ankleR","ln-detail"],["hipR","legRI","ln-detail"],["legRI","ankleR","ln-detail"],
  ["headTop","chin","ln-axis"],["chin","navel","ln-axis"],["navel","hipC","ln-axis"]
];

/* ============================ 渲染 ============================ */
function anchorLookup(view){
  var m={};
  P.forEach(function(p){ if(p[3][0]===view){ (m[p[3][1]]=m[p[3][1]]||[]).push(p[0]); } });
  return m;
}
var AM={face:anchorLookup("face"),body:anchorLookup("body"),profile:anchorLookup("profile")};

function draw(svgId,pts,edges,view,gridStep){
  var svg=document.getElementById(svgId),h="",am=AM[view]||{};
  if(SHOW.grid){
    var vb=svg.getAttribute("viewBox").split(" ").map(Number);
    for(var x=0;x<=vb[2];x+=gridStep) h+='<line class="grid-l" x1="'+x+'" y1="0" x2="'+x+'" y2="'+vb[3]+'"/>';
    for(var y=0;y<=vb[3];y+=gridStep) h+='<line class="grid-l" x1="0" y1="'+y+'" x2="'+vb[2]+'" y2="'+y+'"/>';
  }
  if(SHOW.lines) edges.forEach(function(e){
    var a=pts[e[0]],b=pts[e[1]]; if(!a||!b) return;
    h+='<line class="'+e[2]+'" x1="'+a.x.toFixed(1)+'" y1="'+a.y.toFixed(1)+'" x2="'+b.x.toFixed(1)+'" y2="'+b.y.toFixed(1)+'"/>';
  });
  if(SHOW.points) Object.keys(pts).forEach(function(id){
    var p=pts[id],idlist=am[id]||[],isA=SHOW.anchors&&idlist.length>0;
    var isHL=idlist.some(function(k){return k===HL;});
    var cls="pt"+(isA?" anchor":"")+(isHL?" hl":"");
    var r=isHL?3.6:(isA?2.5:1.7);
    h+='<circle class="'+cls+'" cx="'+p.x.toFixed(1)+'" cy="'+p.y.toFixed(1)+'" r="'+r+'" data-id="'+id+'" data-view="'+view+'"/>';
    if(SHOW.labels){
      var lab=isA?(PMAP[idlist[0]]?PMAP[idlist[0]][1]:id):id;
      h+='<text class="lbl'+(isA?" anchor":"")+'" x="'+(p.x+3).toFixed(1)+'" y="'+(p.y-2).toFixed(1)+'">'+esc(lab)+'</text>';
    }
  });
  svg.innerHTML=h;
}
function esc(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}

function matrixRows(){
  var defs=[
    ["骨相外轮廓",["cranium","forehead","faceRatio","cheek","faceDepth","jaw","chinW","chinL","cheekSoft"]],
    ["眼部结构",["eyeLen","eyeH","eyeTail","lidFold"]],
    ["眉部结构",["browPeak","browDensity","browAngle"]],
    ["鼻部结构",["noseRoot","noseBridge","noseLen","noseW","noseTip"]],
    ["唇口结构",["philtrum","mouthW","upperLip","lowerLip","mouthCorner"]],
    ["五官布局",["browEye","eyeGap"]]
  ];
  return defs.map(function(d){
    var sum=0;d[1].forEach(function(k){sum+=Math.abs(v(k));});
    var pct=Math.min(100,Math.round(sum/(d[1].length*2)*100));
    return '<div class="mx-row"><span>'+d[0]+'</span><div class="mx-bar"><i style="width:'+pct+'%"></i></div><span class="mx-val">'+pct+'%</span></div>';
  }).join("");
}

/* ============================ 提示词 ============================ */
function buildPrompt(){
  var gp={};P.forEach(function(p){(gp[p[2]]=gp[p[2]]||[]).push(p);});
  function block(g){return gp[g].filter(function(p){return v(p[0])!==0;}).map(function(p){return phrase(p,v(p[0]));}).join("；");}
  var ratio=(5+(v("headBody")+2)).toFixed(1);
  var shoulder=(1.6+(v("shoulder")+2)*0.15).toFixed(2);
  var bodyExtra="约 "+ratio+" 头身，肩宽约 "+shoulder+" 头宽";
  var bodyTxt=block("body");
  if(bodyTxt) bodyTxt+="；"+bodyExtra; else bodyTxt=bodyExtra;
  var person=[
    gp.bone.filter(function(p){return v(p[0])!==0;}).length?"【面部骨相】"+(block("bone")||"面部结构按标准比例"):"【面部骨相】面部结构按标准比例，未作倾向性调整",
    "【五官布局】"+(block("feat")||"五官比例与位置按标准关系，未作倾向性调整"),
    "【体型姿态】"+bodyTxt,
    "【妆发与轮廓】"+(block("look")||"发量与服装廓形适中")
  ].join("\n");
  var meta="角色设定："+OPT.age+" / "+OPT.gender+" / "+OPT.stance+" / "+OPT.role+" / "+OPT.tone+"基调 / "+OPT.drama;
  if(OPT.direction) meta+=" / 结构方向："+OPT.direction;
  meta+=" / 五官浓淡："+OPT.contrast+" / 神态："+OPT.profile;
  if(TOPIC.length) meta+="\n题材美学词（最多 3 个）："+TOPIC.join("、");
  var show="纯白无缝背景，左侧正脸头肩近景，右侧全身正面、90 度侧面、背面三视图；柔和中性正前塑形光，五官、发际线、全身轮廓与衣装材质清楚；四视同身份、同造型、同年龄感，轻落地阴影，不强化背光或雾。";
  var optics=OPT.optics==="CLEAN"?"CLEAN 光学：柔焦精修与清澈眼神光，无强背光、无发丝肩部光圈、无背景发光溢出。":"DREAM 光学：柔和背景光晕与发丝光透，眼鼻唇核心保持清澈精细。";
  if(MODE==="brief") return person;
  return (MEDIUM[OPT.medium]||"")+"\n"+meta+"\n"+person+"\n【版式与光学】"+show+optics+"\n【一致性】四视图仅改变观察角度，不改变五官比例、年龄感、发际线、发型结构与服装穿着状态。";
}

/* ============================ UI 构建 ============================ */
function buildOptions(){
  var h="";
  OPTIONS.forEach(function(o){
    h+='<div><label for="opt-'+o.id+'">'+o.label+'</label><select id="opt-'+o.id+'" data-opt="'+o.id+'">';
    o.list.forEach(function(x){h+='<option value="'+esc(x[0])+'"'+(OPT[o.id]===x[0]?" selected":"")+'>'+esc(x[1])+'</option>';});
    h+='</select></div>';
  });
  document.getElementById("optGrid").innerHTML=h;
  document.getElementById("optCount").textContent=OPTIONS.length+" 组";
  document.getElementById("topicList").innerHTML=TOPICS.map(function(t){
    return '<label data-topic="'+esc(t)+'"><input type="checkbox"><span>'+esc(t)+'</span></label>';
  }).join("");
  document.getElementById("optGrid").addEventListener("change",function(e){
    var id=e.target.getAttribute("data-opt"); if(id){OPT[id]=e.target.value;refresh();}
  });
  document.getElementById("topicList").addEventListener("click",function(e){
    var l=e.target.closest("label[data-topic]"); if(!l)return;
    var t=l.getAttribute("data-topic"),i=TOPIC.indexOf(t);
    if(i>=0){TOPIC.splice(i,1);l.classList.remove("on");l.querySelector("input").checked=false;}
    else if(TOPIC.length>=3){flash("题材美学词最多 3 个（style-lexicon 规则）",true);return;}
    else {TOPIC.push(t);l.classList.add("on");l.querySelector("input").checked=true;}
    document.getElementById("topicCount").textContent=TOPIC.length+" / 3";
    refresh();
  });
}
function buildParams(){
  var h="";
  GROUPS.forEach(function(g,gi){
    var items=P.filter(function(p){return p[2]===g[0];});
    h+='<details class="group" data-group="'+g[0]+'"'+(gi===0?" open":"")+'><summary>'+g[1]+'<span class="cnt">'+items.length+' 项</span></summary><div class="inner">';
    items.forEach(function(p){
      h+='<div class="row" id="row-'+p[0]+'" data-pid="'+p[0]+'" data-name="'+esc(p[1])+'">'+
        '<div class="r1"><span class="nm" data-jump="'+p[0]+'">'+esc(p[1])+'</span><span class="val" id="val-'+p[0]+'"></span></div>'+
        '<input type="range" min="-2" max="2" step="1" value="0" data-p="'+p[0]+'">'+
        '<div class="src">锚点：'+p[3][0]+' / '+p[3][1]+' · 来源：'+esc(p[6])+'</div></div>';
    });
    h+='</div></details>';
  });
  document.getElementById("paramGroups").innerHTML=h;
  document.getElementById("paramGroups").addEventListener("input",function(e){
    var id=e.target.getAttribute("data-p"); if(!id)return;
    S[id]=parseInt(e.target.value,10); syncRow(id); refresh();
  });
  document.getElementById("paramGroups").addEventListener("mouseover",function(e){
    var id=e.target.getAttribute&&e.target.getAttribute("data-p");
    if(id&&HL!==id){HL=id;refresh();}
  });
  document.getElementById("paramGroups").addEventListener("mouseout",function(e){
    if(e.target.getAttribute&&e.target.getAttribute("data-p")&&HL){HL=null;refresh();}
  });
  document.getElementById("paramGroups").addEventListener("click",function(e){
    var j=e.target.getAttribute&&e.target.getAttribute("data-jump");
    if(j) focusParam(j);
  });
}
function syncRow(id){
  var el=document.getElementById("val-"+id); if(el)el.textContent=vName(v(id));
  var r=document.querySelector('input[data-p="'+id+'"]'); if(r)r.value=v(id);
}
function focusParam(id){
  var row=document.getElementById("row-"+id); if(!row)return;
  var d=row.closest("details"); if(d)d.open=true;
  var g=row.closest(".group"); if(g)g.open=true;
  row.scrollIntoView({block:"center",behavior:"smooth"});
  row.classList.add("flash"); setTimeout(function(){row.classList.remove("flash");},1600);
  HL=id;refresh(); setTimeout(function(){HL=null;refresh();},1600);
}
function buildToggles(){
  var defs=[["points","显示点"],["lines","显示线"],["anchors","锚点高亮"],["labels","显示标签"],["grid","显示网格"]];
  document.getElementById("showToggles").innerHTML=defs.map(function(d){
    return '<button class="'+(SHOW[d[0]]?"primary":"ghost")+'" data-show="'+d[0]+'">'+d[1]+'</button>';
  }).join("");
  document.getElementById("showToggles").addEventListener("click",function(e){
    var k=e.target.getAttribute("data-show"); if(!k)return;
    SHOW[k]=!SHOW[k];e.target.className=SHOW[k]?"primary":"ghost";refresh();
  });
}
function buildPresets(){
  var s=document.getElementById("preset");
  Object.keys(PRESETS).forEach(function(k){var o=document.createElement("option");o.value=k;o.textContent=k;s.appendChild(o);});
  s.addEventListener("change",function(){
    if(!s.value)return; applyPreset(PRESETS[s.value]); flash("已载入预设："+s.value);
  });
}
function applyPreset(o){
  P.forEach(function(p){S[p[0]]=o[p[0]]||0;});
  P.forEach(syncRow); refresh();
}
function randomize(){
  /* 按 casting-variation 六组面容做结构性对立，不为凑差异改服饰颜色 */
  var axes={bone:2,feat:2,body:1,look:1};
  P.forEach(function(p){
    var amp=axes[p[2]]||1;
    S[p[0]]=Math.round((Math.random()*2-1)*2*amp/2);
    if(S[p[0]]>2)S[p[0]]=2; if(S[p[0]]<-2)S[p[0]]=-2;
  });
  /* 保证至少 4 组面容有非零结构差异 */
  ["cranium","cheek","jaw","eyeLen","eyeGap","noseBridge","noseW","upperLip","chinL"].forEach(function(k){
    if(v(k)===0)S[k]=Math.random()<0.5?-2:2;
  });
  P.forEach(syncRow);refresh();flash("已按六组面容差异矩阵生成一版结构性参数");
}
function reset(){
  P.forEach(function(p){S[p[0]]=0;});P.forEach(syncRow);
  TOPIC=[];document.querySelectorAll("#topicList label").forEach(function(l){l.classList.remove("on");l.querySelector("input").checked=false;});
  document.getElementById("topicCount").textContent="0 / 3";
  document.getElementById("preset").value="";HL=null;refresh();flash("已重置为中性基准");
}
function flash(msg,err){
  var el=document.getElementById("status");el.textContent=msg;el.className="status"+(err?" err":"");
  clearTimeout(flash._t);flash._t=setTimeout(function(){el.textContent="";},3200);
}

/* ============================ 刷新 ============================ */
function refresh(){
  draw("svgFace",facePoints(),E_FACE,"face",25);
  draw("svgBody",bodyPoints(),E_BODY,"body",25);
  draw("svgProfile",profilePointsFinal(),E_PROFILE,"profile",25);
  document.getElementById("matrix").innerHTML=matrixRows();
  var t=buildPrompt();
  document.getElementById("prompt").value=t;
  document.getElementById("pLen").textContent=t.length+" 字 · 模式："+(MODE==="full"?"完整提示词":"仅人物描述");
}

/* ============================ 图上交互 ============================ */
function bindSvg(id,view){
  var svg=document.getElementById(id);
  svg.addEventListener("mousemove",function(e){
    var c=e.target.getAttribute&&e.target.getAttribute("data-id"),tip=document.getElementById("tip");
    if(!c){tip.style.display="none";return;}
    var ids=(AM[view]||{})[c]||[];
    var txt=ids.length?ids.map(function(k){return PMAP[k][1]+"："+vName(v(k));}).join("<br>"):"结构点 / "+c;
    tip.innerHTML=txt;tip.style.display="block";tip.style.left=(e.clientX+14)+"px";tip.style.top=(e.clientY+14)+"px";
  });
  svg.addEventListener("mouseleave",function(){document.getElementById("tip").style.display="none";});
  svg.addEventListener("click",function(e){
    var c=e.target.getAttribute&&e.target.getAttribute("data-id");if(!c)return;
    var ids=(AM[view]||{})[c]||[];if(ids.length)focusParam(ids[0]);
  });
}

/* ============================ 按钮与导入导出 ============================ */
function copyPrompt(){
  var ta=document.getElementById("prompt");
  ta.select();ta.setSelectionRange(0,999999);
  var ok=false;
  try{ok=document.execCommand("copy");}catch(e){}
  if(!ok&&navigator.clipboard){navigator.clipboard.writeText(ta.value).then(function(){flash("提示词已复制");});return;}
  flash(ok?"提示词已复制到剪贴板":"已全选文本，请按 Ctrl+C 复制",!ok);
}
function exportJSON(){
  var data={format:"flova-face-dotmap/v1",params:{},options:{},topics:TOPIC.slice()};
  P.forEach(function(p){data.params[p[0]]=v(p[0]);});
  for(var k in OPT)data.options[k]=OPT[k];
  document.getElementById("ioBox").value=JSON.stringify(data,null,2);
  document.getElementById("ioDetails").open=true;
  flash("参数 JSON 已输出到下方文本框（未触发下载）");
}
function importJSON(){
  var raw=document.getElementById("ioBox").value.trim();
  if(!raw){flash("请先在下方粘贴参数 JSON",true);return;}
  try{
    var d=JSON.parse(raw);
    if(!d.params)throw new Error("缺少 params 字段");
    P.forEach(function(p){if(typeof d.params[p[0]]==="number")S[p[0]]=Math.max(-2,Math.min(2,Math.round(d.params[p[0]])));});
    if(d.options)for(var k in d.options){if(k in OPT)OPT[k]=d.options[k];}
    if(Array.isArray(d.topics))TOPIC=d.topics.slice(0,3);
    P.forEach(syncRow);
    document.querySelectorAll("#optGrid select").forEach(function(s){s.value=OPT[s.getAttribute("data-opt")];});
    document.querySelectorAll("#topicList label").forEach(function(l){
      var on=TOPIC.indexOf(l.getAttribute("data-topic"))>=0;l.classList.toggle("on",on);l.querySelector("input").checked=on;
    });
    document.getElementById("topicCount").textContent=TOPIC.length+" / 3";
    refresh();flash("参数导入成功，点阵图与提示词已更新");
  }catch(e){flash("导入失败："+e.message,true);}
}
function init(){
  buildOptions();buildParams();buildToggles();buildPresets();
  P.forEach(syncRow);
  ["svgFace","svgBody","svgProfile"].forEach(function(id,i){bindSvg(id,["face","body","profile"][i]);});
  document.getElementById("btnRandom").onclick=randomize;
  document.getElementById("btnReset").onclick=reset;
  document.getElementById("btnToggleAll").onclick=function(){
    var ds=document.querySelectorAll(".group"),open=Array.prototype.some.call(ds,function(d){return !d.open;});
    ds.forEach(function(d){d.open=open;});this.textContent=open?"收起全部":"展开全部";
  };
  document.getElementById("btnFull").onclick=function(){MODE="full";this.className="primary";document.getElementById("btnBrief").className="ghost";refresh();};
  document.getElementById("btnBrief").onclick=function(){MODE="brief";this.className="primary";document.getElementById("btnFull").className="ghost";refresh();};
  document.getElementById("btnCopy").onclick=copyPrompt;
  document.getElementById("btnExport").onclick=exportJSON;
  document.getElementById("btnImport").onclick=importJSON;
  document.getElementById("search").addEventListener("input",function(){
    var q=this.value.trim();
    document.querySelectorAll(".row").forEach(function(r){
      var hit=!q||r.getAttribute("data-name").indexOf(q)>=0;
      r.classList.toggle("hidden",!hit);
    });
    if(q)document.querySelectorAll(".group").forEach(function(d){d.open=true;});
  });
  refresh();
}
init();

  /* 纯函数：给定任意参数组 vals 生成人物描写（供引导器「手动设计五版」复用，不依赖内部 S） */
  function _pureBlock(g, vals){
    return P.filter(function(p){return p[2]===g;}).filter(function(p){return (vals[p[0]]||0)!==0;}).map(function(p){return phrase(p, vals[p[0]]||0);}).join("；");
  }
  function _purePerson(vals, opts){
    opts=opts||{};
    var ratio=(5+((vals.headBody||0)+2)).toFixed(1);
    var shoulder=(1.6+((vals.shoulder||0)+2)*0.15).toFixed(2);
    var bodyExtra="约 "+ratio+" 头身，肩宽约 "+shoulder+" 头宽";
    var bodyTxt=_pureBlock("body",vals);
    if(bodyTxt) bodyTxt+="；"+bodyExtra; else bodyTxt=bodyExtra;
    var bone=_pureBlock("bone",vals);
    var parts=[
      (bone? "【面部骨相】"+bone : "【面部骨相】面部结构按标准比例，未作倾向性调整"),
      "【五官布局】"+(_pureBlock("feat",vals)||"五官比例与位置按标准关系，未作倾向性调整"),
      "【体型姿态】"+bodyTxt
    ];
    if(opts.look!==false) parts.push("【妆发与轮廓】"+(_pureBlock("look",vals)||"发量与服装廓形适中"));
    return parts.join("\n");
  }

    window.DM = {
      refresh: refresh, randomize: randomize, reset: reset,
      importJSON: importJSON, exportJSON: exportJSON, focusParam: focusParam,
      applyPreset: applyPreset, personText: dmPersonText,
      applyToGuide: applyToGuide, clearFromGuide: clearFromGuide,
      faceBlock: function(v,o){return _purePerson(v||{},o);},
      getFaceVals: function(){ var o={}; P.forEach(function(p){ o[p[0]]=S[p[0]]||0; }); return o; },
      PARAMS: P, GROUPS: GROUPS,
      FACE6: {"骨相外轮廓":["cranium","forehead","faceRatio","cheek","faceDepth","jaw","chinW","chinL","cheekSoft"],"眼部结构":["eyeLen","eyeH","eyeTail","lidFold"],"眉部结构":["browPeak","browDensity","browAngle"],"鼻部结构":["noseRoot","noseBridge","noseLen","noseW","noseTip"],"唇口结构":["philtrum","mouthW","upperLip","lowerLip","mouthCorner"],"五官布局":["browEye","eyeGap"]}
    };

  function dmPersonText(){
    var o = MODE; MODE='brief';
    var t = buildPrompt(); MODE = o;
    return t;
  }
  function applyToGuide(){
    var txt = (dmPersonText()||'').trim();
    if(!txt){ flash('请先调整点阵图参数'); return; }
    if(window.S) window.S.dotmapFace = txt;
    try{ if(window.save) window.save(); }catch(e){}
    try{ if(window.render) window.render(); }catch(e){}
    var b=document.getElementById('dmApplied'); if(b)b.style.display='';
    flash('已写入引导器：最终提示词的人物描写由点阵图参数驱动');
    if(window.aiNav) setTimeout(function(){ try{window.aiNav('result');}catch(e){} },320);
  }
  function clearFromGuide(){
    if(window.S) window.S.dotmapFace='';
    try{ if(window.save) window.save(); }catch(e){}
    try{ if(window.render) window.render(); }catch(e){}
    var b=document.getElementById('dmApplied'); if(b)b.style.display='none';
    flash('已清除点阵图写入');
  }
  })();
})();
