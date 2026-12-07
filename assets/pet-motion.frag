// TeamAgent desktop character motion, gesture effects and speech balloon.
// Host: desktop GLSL / glslViewer. 976 x 452. The two 488px halves hold
// straight sRGB and coverage separately so even RGB-only capture works.
#ifdef GL_ES
precision highp float;
#endif
uniform vec2 u_resolution;
const float PI = 3.141592653589793;
const float TAU = 6.283185307179586;
const vec3 INK = vec3(0.104, 0.165, 0.245);
const vec3 MINT = vec3(0.359, 0.851, 0.760);
const vec3 SUN = vec3(1.000, 0.797, 0.355);
const vec3 ROSE = vec3(1.000, 0.520, 0.469);

// Source-over in premultiplied form. The RGB image is unassociated once
// at export. Semi-transparent edge pixels keep the pigment of their shape.
void layer(inout vec4 canvas, vec3 pigment, float coverage) {
    float a = clamp(coverage, 0.0, 1.0);
    canvas = vec4(pigment * a, a) + canvas * (1.0 - a);
}
float edge(float d, float aa) {
    return 1.0 - smoothstep(-aa, aa, d);
}
// Distance-to-line-segment primitive from the local sdf2d reference.
float segment(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h);
}
// Four-point sparkle with concave, gently curved sides.
float sparkle(vec2 p, float size) {
    vec2 q = abs(p) / vec2(size * 0.78, size);
    return (pow(q.x, 0.68) + pow(q.y, 0.68) - 1.0) * size * 0.68;
}
void inkShape(inout vec4 s, float d, vec3 pigment, float opacity) {
    layer(s, INK, edge(d - 1.05, 0.75) * opacity);
    layer(s, pigment, edge(d, 0.75) * opacity);
}
void star(inout vec4 s, vec2 p, vec2 centre, float size, vec3 pigment, float opacity) {
    inkShape(s, sparkle(p - centre, size), pigment, opacity);
}
float pulse(float p) { return pow(max(0.0, sin(PI * clamp(p, 0.0, 1.0))), 2.0); }

vec4 gestureTile(vec2 p, int row, float t) {
    vec4 s = vec4(0.0);
    float fade = 1.0 - 0.78 * smoothstep(0.62, 1.0, t);
    if (row == 0) {
        vec2 centre = vec2(48.0, 69.0);
        vec2 r = vec2(12.0 + 23.0*t, 3.0 + 6.0*t);
        vec2 v = p - centre;
        // Project the ellipse's normalized radius back onto its local normal.
        float ellipse = (length(v/r)-1.0) / max(0.10, length(v/(r*r))/max(length(v/r),0.001));
        inkShape(s, abs(ellipse) - (1.7 - 0.65*t), MINT, fade);
        star(s,p,centre+vec2(-18.0-13.0*t,-6.0-13.0*t),4.2-1.6*t,SUN,fade);
        star(s,p,centre+vec2(15.0+12.0*t,-4.0-21.0*t),5.8-2.0*t,SUN,fade);
        layer(s,ROSE,edge(length(v-vec2(-2.0-4.0*t,-7.0-22.0*t))-2.0,0.7)*fade);
    } else if (row == 1) {
        vec2 drift = vec2(6.0,-5.0) * t;
        star(s,p,vec2(57.0,39.0)+drift,9.5-2.2*t,SUN,fade);
        star(s,p,vec2(31.0,56.0)+drift*0.6,4.0,MINT,fade);
        inkShape(s,segment(p,vec2(18.0,39.0)+drift,vec2(32.0,36.0)+drift)-1.3,ROSE,fade);
        inkShape(s,segment(p,vec2(31.0,22.0)+drift,vec2(40.0,27.0)+drift)-1.25,MINT,fade);
        layer(s,SUN,edge(length(p-(vec2(69.0,52.0)+drift))-1.8,0.7)*fade);
    } else {
        star(s,p,vec2(43.0-6.0*t,41.0-7.0*t),10.5-2.6*t,SUN,fade);
        star(s,p,vec2(60.0+8.0*t,56.0-4.0*t),6.5-1.2*t,MINT,fade);
        star(s,p,vec2(36.0-7.0*t,65.0+t),3.5,ROSE,fade);
        layer(s,ROSE,edge(length(p-vec2(59.0+5.0*t,27.0-7.0*t))-2.1,0.7)*fade);
        layer(s,MINT,edge(length(p-vec2(21.0-3.0*t,46.0-5.0*t))-1.8,0.7)*fade);
    }
    return s;
}

float roundedBody(vec2 p) {
    vec2 q = abs(p - vec2(115.0,36.5)) - vec2(110.0,34.0) + vec2(13.0);
    return length(max(q,0.0)) + min(max(q.x,q.y),0.0) - 13.0;
}
float plane(vec2 p, vec2 a, vec2 b) {
    vec2 n = normalize(vec2(b.y-a.y, a.x-b.x));
    return dot(p-a,n);
}
float balloonDistance(vec2 p) {
    vec2 a=vec2(220.5,42.0), b=vec2(241.5,58.5), c=vec2(217.0,56.0);
    float tail = max(max(plane(p,a,b),plane(p,b,c)),plane(p,c,a));
    return min(roundedBody(p),tail);
}
vec4 speechBalloon(vec2 px) {
    vec2 p = px * 0.5;
    vec4 s = vec4(0.0);
    float d = balloonDistance(p);
    float shadow = edge(balloonDistance(p-vec2(1.7,2.8)),1.05);
    layer(s,INK,0.38*shadow);
    layer(s,INK,edge(d,0.42));
    float paper = edge(d+1.45,0.46);
    vec3 tint = mix(vec3(1.0,0.987,0.931),vec3(1.0,0.961,0.895),clamp(p.y/77.0,0.0,1.0));
    // Small, clipped print dots only in the outer corners. Typography sits
    // on quiet opaque paper and is added natively using the system font.
    float corner = max(1.0-smoothstep(3.0,21.0,length(p-vec2(13.0,5.0))),
                       1.0-smoothstep(4.0,23.0,length(p-vec2(219.0,64.0))));
    float dotMask = edge(length(mod(p+vec2(p.y*0.14,0.0),4.3)-vec2(2.15))-0.66,0.34);
    layer(s,mix(tint,vec3(0.86,0.63,0.40),0.27*corner*dotMask),paper);
    return s;
}

// Rows: idle, working, greeting, jump, sway, dragging. At native scale
// 1, channels encode +/-12px, +/-42px (down is positive), +/-12deg.
vec3 actionSample(int row, float t) {
    float dx=0.0, dy=0.0, tilt=0.0;
    float wave=sin(TAU*t);
    if (row==0) { dx=0.4*wave; dy=-1.5*pulse(t); tilt=0.8*wave; }
    else if (row==1) { dx=1.4*wave; dy=-2.9*pulse(t); tilt=2.1*wave; }
    else if (row==2) {
        dx=2.0*wave*pulse(t); dy=5.0*pulse(t)*cos(TAU*(t-0.45)); tilt=6.5*wave*pulse(t);
    } else if (row==3) {
        float air=clamp((t-0.09)/0.70,0.0,1.0);
        dy=3.3*pulse(t/0.09) - 39.2*4.0*air*(1.0-air) + 3.1*pulse((t-0.79)/0.21);
        dx=3.6*sin(TAU*air)*sin(PI*air); tilt=6.2*sin(TAU*air)*sin(PI*air);
    } else if (row==4) { dx=7.0*wave; dy=-3.0*wave*wave; tilt=9.6*wave; }
    else { dx=2.0*wave; dy=-1.6*pulse(t); tilt=-5.5*wave; }
    vec3 normalized = vec3(dx/12.0,dy/42.0,tilt/12.0);
    return floor(128.5+127.0*clamp(normalized,-1.0,1.0))/255.0;
}
void main() {
    vec2 px=vec2(gl_FragCoord.x, u_resolution.y-gl_FragCoord.y);
    bool alphaHalf=px.x>=488.0;
    px.x=mod(px.x,488.0);
    vec4 s=vec4(0.0);
    if (px.y<288.0 && px.x<384.0) {
        int row=int(floor(px.y/96.0));
        float t=floor(px.x/96.0)/3.0;
        s=gestureTile(mod(px,96.0),row,t);
    } else if(px.y>=288.0 && px.y<446.0) {
        s=speechBalloon(px-vec2(0.0,288.0));
    } else if(px.y>=446.0 && px.x<128.0) {
        s=vec4(actionSample(int(floor(px.y-446.0)),floor(px.x)/127.0),1.0);
    }
    gl_FragColor=vec4(alphaHalf?vec3(s.a):s.rgb/max(s.a,0.0001),1.0);
}
