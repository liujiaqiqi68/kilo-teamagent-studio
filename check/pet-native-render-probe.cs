// Exercise the release EXE and its shipped PNGs on a private, never-shown HWND.
// The output sheet is rendered directly from its DIB. It contains no desktop pixels.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;
class NativeRenderProbe {
  const BindingFlags Private=BindingFlags.Instance|BindingFlags.NonPublic;
  static object Call(object o,string name,params object[] args){return o.GetType().GetMethod(name,Private).Invoke(o,args);}
  static object Get(object o,string n){return o.GetType().GetField(n,Private).GetValue(o);}
  static void Put(object o,string n,object v){o.GetType().GetField(n,Private).SetValue(o,v);}
  static void Need(bool v,string why){if(!v)throw new Exception(why);}
  static Bitmap Paint(object form){
    Call(form,"Render");object layer=Get(form,"layer");
    return new Bitmap((Bitmap)layer.GetType().GetProperty("Frame").GetValue(layer,null));
  }
  static int BodyTop(Bitmap b,Point foot,float dpi){
    int lo=Math.Max(0,foot.X-(int)(28*dpi)),hi=Math.Min(b.Width-1,foot.X+(int)(28*dpi));
    for(int y=0;y<Math.Min(foot.Y,b.Height);y++)for(int x=lo;x<=hi;x++)if(b.GetPixel(x,y).A>176)return y;
    throw new Exception("No solid character pixels");
  }
  static void Slot(Graphics g,Bitmap b,int col,int row,Size cell,Color bg){
    Rectangle dest=new Rectangle(col*cell.Width,row*cell.Height,cell.Width,cell.Height);
    using(SolidBrush brush=new SolidBrush(bg))g.FillRectangle(brush,dest);
    g.DrawImageUnscaled(b,dest.Location);
  }
  [DllImport("user32.dll")] static extern int GetGuiResources(IntPtr process,int kind);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h,int index);
  static long Now(object form){return ((Stopwatch)Get(form,"clock")).ElapsedMilliseconds;}
  static object Packet(Type t,int j,string action){
    object p=Activator.CreateInstance(t);
    var vals=new Dictionary<string,object>{{"version",1},{"rev",4},{"seed","00000003"},{"index",2},{"kind","issue"},{"label","历史测试样例"},{"model","测试主代理"},{"speech","这里显示合成核验输入。"},{"quiet",true},{"jump",j},{"action",action}};
    foreach(var kv in vals)t.GetProperty(kv.Key).SetValue(p,kv.Value,null);return p;
  }
  [STAThread] static int Main(string[] args){
    Assembly product=Assembly.LoadFrom(args[0]);Type wt=product.GetType("TeamAgentPet.PetWindow",true),pt=product.GetType("TeamAgentPet.Packet",true);
    wt.GetMethod("EnableDpi").Invoke(null,null);
    using(IDisposable art=(IDisposable)Activator.CreateInstance(product.GetType("TeamAgentPet.Art",true),args[1]))
    using(MemoryStream output=new MemoryStream())
    using(StreamWriter writer=new StreamWriter(output,new UTF8Encoding(false)))
    using(Form f=(Form)Activator.CreateInstance(wt,art,writer)){
      IntPtr hwnd=f.Handle;
      Need(!f.Visible,"probe must not show a window");Put(f,"initialized",true);
      System.Threading.Thread.Sleep(900); // Sample fixed phases against a positive monotonic epoch.
      Rectangle wa=Screen.FromHandle(hwnd).WorkingArea;
      Point saved=new Point(wa.Left+wa.Width/2,wa.Top+wa.Height*3/4);
      object initial=Packet(pt,0,"jump");pt.GetProperty("left").SetValue(initial,saved.X,null);pt.GetProperty("top").SetValue(initial,saved.Y,null);
      Call(f,"Receive",initial,Now(f));Need((Point)Get(f,"anchor")==saved,"initial physical anchor");
      Need((GetWindowLong(hwnd,-20)&0x80000)!=0,"per-pixel layered window style");
      Put(f,"motionAllowed",true);Put(f,"hovering",false);
      using(Bitmap rest=Paint(f)){
        Point foot=(Point)Get(f,"foot");float dpi=(float)Get(f,"scale");
        int restTop=BodyTop(rest,foot,dpi),nSoft=0;var alphas=new HashSet<byte>();
        for(int y=0;y<rest.Height;y++)for(int x=0;x<rest.Width;x++){
          byte a=rest.GetPixel(x,y).A;
          if(a>2&&a<251){nSoft++;alphas.Add(a);}
        }
        Need(nSoft>80&&alphas.Count>55,"smooth translucent silhouette");
        Call(f,"Receive",Packet(pt,1,"jump"),Now(f));long now=Now(f);
        Need((long)Get(f,"gestureStart")>=0&&Get(f,"gesture").ToString()=="Jump","explicit jump during historical error + quiet");
        Put(f,"gestureStart",now-440L);
        using(Bitmap jump=Paint(f)){
          int jumpPixels=restTop-BodyTop(jump,foot,dpi);
          Need(jumpPixels>=27*dpi,"visible jump height");
          long started=(long)Get(f,"gestureStart");Call(f,"Receive",Packet(pt,1,"jump"),Now(f));Need((long)Get(f,"gestureStart")==started,"heartbeat must not replay");
          Put(f,"motionAllowed",false);Put(f,"gestureStart",Now(f)-440L);int reduced;
          using(Bitmap small=Paint(f))reduced=restTop-BodyTop(small,foot,dpi);
          Need(reduced>5*dpi&&reduced<jumpPixels,"reduced motion still responds");
          Put(f,"motionAllowed",true);
          Call(f,"Receive",Packet(pt,2,"dance"),Now(f));Need(Get(f,"gesture").ToString()=="Sway","dance sequence");
          Put(f,"gestureStart",Now(f)-400L);
          using(Bitmap dance=Paint(f)){
            Call(f,"Receive",Packet(pt,3,"wave"),Now(f));Need(Get(f,"gesture").ToString()=="Greet","greet sequence");
            Put(f,"gestureStart",Now(f)-365L);
            using(Bitmap wave=Paint(f))
            using(Bitmap sheet=new Bitmap(rest.Width*2,rest.Height*2,PixelFormat.Format24bppRgb)){
              using(Graphics g=Graphics.FromImage(sheet)){
                Slot(g,rest,0,0,rest.Size,Color.FromArgb(247,247,245));
                Slot(g,jump,1,0,rest.Size,Color.FromArgb(27,31,44));
                Slot(g,dance,0,1,rest.Size,Color.FromArgb(27,31,44));
                Slot(g,wave,1,1,rest.Size,Color.FromArgb(247,247,245));
              }
              sheet.Save(args[2],ImageFormat.Png);
            }
          }
          Call(f,"SavePosition");Need(Encoding.UTF8.GetString(output.ToArray()).Contains("position:"+saved.X+","+saved.Y),"IPC persistence");
          Point impossible=new Point(95000,-93000);Call(f,"Place",impossible,impossible);
          Point clamped=(Point)Get(f,"anchor");Need(Screen.FromPoint(clamped).WorkingArea.Contains(clamped),"screen rescue");
          Call(f,"Place",saved,saved);Call(f,"Render");
          int before=GetGuiResources(Process.GetCurrentProcess().Handle,0);
          for(int i=0;i<100;i++){Put(f,"gestureStart",Now(f)-i*8L);Call(f,"Render");}
          int after=GetGuiResources(Process.GetCurrentProcess().Handle,0);
          Need(after-before<=3,"GDI handle growth");
          var summary=new {status="PASS",hiddenWindow=true,soft_pixels=nSoft,distinct_intermediate_alphas=alphas.Count,
            logical_jump_height=jumpPixels/dpi,reduced_motion_jump_height=reduced/dpi,manual_jump_in_issue_and_quiet=true,
            heartbeat_no_replay=true,dance_and_greet=true,persisted_desktop_anchor=true,offscreen_position_rescued=true,gdi_growth_100_frames=after-before,
            note="Synthetic packets, private window, production DIB. Mouse delivery and visual acceptance are separate."};
          Console.WriteLine(new JavaScriptSerializer().Serialize(summary));
        }
      }
    }
    return 0;
  }
}

