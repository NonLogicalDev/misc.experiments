#version 330 core
in vec2 pos;
out vec4 frag;
uniform sampler2D frontY, frontUV, frontV, backY, backUV, backV;
uniform float color[12];
uniform vec2 size;
uniform vec3 angles;
uniform vec2 scales;
uniform float projection;
uniform int layoutId, mode, turns;
uniform mat3 pose;
uniform float c[23], adjust[8];
const float pi=3.14159265359;

vec3 sampleSource(vec2 uv, bool rear) {
    int i=rear ? 6 : 0;
    float matrix=color[i+4];
    vec3 y=rear ? texture(backY,uv).rgb : texture(frontY,uv).rgb;
    if (matrix == 0.) return y;
    vec2 chroma=rear ? texture(backUV,uv).rg : texture(frontUV,uv).rg;
    if (color[i+5] != 0.)
        chroma.y=rear ? texture(backV,uv).r : texture(frontV,uv).r;
    chroma=(chroma-color[i+3])*color[i+2];
    vec3 u=vec3(0.,-.187324,1.8556), v=vec3(1.5748,-.468124,0.);
    if(matrix==601.) {
        u=vec3(0.,-.344136,1.772);
        v=vec3(1.402,-.714136,0.);
    } else if(matrix==2020.) {
        u=vec3(0.,-.164553,1.8814);
        v=vec3(1.4746,-.571353,0.);
    }
    return clamp(vec3((y.x-color[i])*color[i+1])+u*chroma.x+v*chroma.y,0.,1.);
}

// Same calibration and track order as insta360_core::stitch::Rig.
vec3 lens(vec3 d,bool rear){
    int i=rear?10:0;
    if(rear) d=vec3(c[20]*d.y-c[21]*d.x,c[20]*d.x+c[21]*d.y,-d.z);
    vec2 p=vec2(d.x,-d.y)/(c[i]-d.z);
    float r=dot(p,p);
    float radial=1.+r*(c[i+5]+r*(c[i+6]+r*c[i+7]));
    vec2 tangent=vec2(c[i+9],c[i+8]);
    vec2 uv=vec2(c[i+3],c[i+4])+vec2(c[i+1],c[i+2])*
        (p*(radial+2.*dot(tangent,p))+r*tangent);
    if(layoutId==1){
        float edge=.5/float(textureSize(frontY,0).y);
        uv=clamp(uv,edge,1.-edge);
        uv.x=.5*(uv.x+(rear?0.:1.));
        rear=false;
    }
    return sampleSource(uv,rear);
}

vec3 preset(int index,vec2 p){
    if(index==0) return vec3(p,1.);
    if(index==2){
        float r=dot(p,p)/16.;
        return vec3(p.x*(1.-r),p.y*(1.+r),(1.-r)*(1.-r)-.25*p.x*p.x);
    }
    if(index==3) return vec3(sin(p.x),sinh(p.y),cos(p.x));
    if(index==5){
        float r=length(p);
        return vec3(p*(r>0.?sin(r)/r:1.),cos(r));
    }
    return vec3(p,1.-.25*dot(p,p));
}

mat2 rotate2(float angle){
    return mat2(cos(angle),sin(angle),-sin(angle),cos(angle));
}

vec3 project(){
    vec2 uv=vec2(.5)+pos*vec2(.5,-.5);
    if(layoutId==3) return sampleSource(rotate2(-float(turns)*.5*pi)*(uv-.5)+.5,false);
    if(mode==2){
        if(layoutId==2) return sampleSource(vec2(fract(uv.x*2.),uv.y),uv.x>=.5);
        return sampleSource(uv,false);
    }
    vec3 d;
    if(mode==1){
        if(layoutId==0) return sampleSource(uv,false);
        vec2 a=pos*vec2(pi,.5*pi);
        d=vec3(sin(a.x)*cos(a.y),sin(a.y),-cos(a.x)*cos(a.y));
    } else {
        float rim=smoothstep(4.,5.,projection);
        vec2 p=.5*pos*size/mix(max(size.x,size.y),min(size.x,size.y),rim);
        if(dot(p,p)*rim*rim>.25) return vec3(0.);
        int index=int(projection);
        vec3 ray=normalize(preset(index,p*scales.x));
        float t=smoothstep(0.,1.,fract(projection));
        if(t>0.){
            vec3 b=normalize(preset(index+1,p*scales.y));
            float angle=acos(clamp(dot(ray,b),-1.,1.));
            if(angle>.001) ray=normalize(ray*sin((1.-t)*angle)+b*sin(t*angle));
        }
        ray.xy=rotate2(angles.z)*ray.xy;
        ray.zy=rotate2(angles.y)*ray.zy;
        ray.zx=rotate2(angles.x)*ray.zx;
        d=vec3(ray.xy,-ray.z);
        if(layoutId==0) return sampleSource(vec2(.5+atan(d.x,-d.z)/(2.*pi),
            .5-asin(clamp(d.y,-1.,1.))/pi),false);
    }
    d=pose*d;
    const float seam=.027;
    if(abs(d.z)>=seam) return lens(d,d.z>=0.);
    return mix(lens(d,false),lens(d,true),.5+.5*d.z/seam);
}

void main(){
    vec3 rgb=project();
    if(adjust[0]!=0.){
        rgb*=adjust[0]*(1.+adjust[6]*vec3(.2,0.,-.2)+adjust[7]*vec3(.09,-.12,.09));
        float luma=dot(rgb,vec3(.299,.587,.114)), y=min(1.,luma), dark=1.-y;
        float lift=1.+adjust[3]*.9*dark*dark*dark*dark;
        float tone=(1.+adjust[1]*.95*(2.*y-1.)*dark)*(1.+adjust[2]*.35*y*y)*lift*lift;
        float muted=1.-min(1.,max(rgb.r,max(rgb.g,rgb.b))-min(rgb.r,min(rgb.g,rgb.b)));
        float chroma=(1.+adjust[5])*(1.+adjust[4]*muted*muted);
        rgb=mix(vec3(luma),rgb,chroma)*tone;
    }
    frag=vec4(rgb,1.);
}
