using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace TeamAgentPet {
  public sealed class Packet {
    public int version { get; set; }
    public int rev { get; set; }
    public int index { get; set; }
    public string seed { get; set; }
    public string model { get; set; }
    public string kind { get; set; }
    public string label { get; set; }
    public string speech { get; set; }
    public bool quiet { get; set; }
    public int cheer { get; set; }
    public int jump { get; set; }
    public string action { get; set; }
    public int? left { get; set; }
    public int? top { get; set; }
  }

  // A top-down DIB and GDI+ share the same premultiplied BGRA pixels.
  // No colour key or binary region is ever applied to the rendered silhouette.
  internal sealed class Layer : IDisposable {
    [StructLayout(LayoutKind.Sequential)]
    private struct BitmapInfo {
      public int size,width,height; public ushort planes,bits;
      public int compression,imageSize,xppm,yppm,colors,important;
    }
    [StructLayout(LayoutKind.Sequential, Pack=1)]
    private struct Blend { public byte op,flags,opacity,format; }
    [DllImport("gdi32.dll",SetLastError=true)] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll",SetLastError=true)] private static extern IntPtr CreateDIBSection(IntPtr dc,ref BitmapInfo info,uint usage,out IntPtr bits,IntPtr section,uint offset);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc,IntPtr bitmap);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr item);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
    [DllImport("user32.dll",SetLastError=true)] private static extern bool UpdateLayeredWindow(IntPtr window,IntPtr dest,ref Point location,ref Size size,IntPtr source,ref Point origin,uint key,ref Blend blend,uint flags);

    private IntPtr dc,dib,previous;
    public Bitmap Frame { get; private set; }
    public Layer(Size size) {
      try {
        dc=CreateCompatibleDC(IntPtr.Zero);
        if(dc==IntPtr.Zero)throw new Win32Exception();
        BitmapInfo info=new BitmapInfo{size=Marshal.SizeOf(typeof(BitmapInfo)),width=size.Width,height=-size.Height,planes=1,bits=32};
        IntPtr bits;
        dib=CreateDIBSection(dc,ref info,0,out bits,IntPtr.Zero,0);
        if(dib==IntPtr.Zero||bits==IntPtr.Zero)throw new Win32Exception();
        previous=SelectObject(dc,dib);
        if(previous==IntPtr.Zero||previous==new IntPtr(-1))throw new Win32Exception();
        Frame=new Bitmap(size.Width,size.Height,size.Width*4,PixelFormat.Format32bppPArgb,bits);
      } catch {Dispose();throw;}
    }
    public void Present(IntPtr hwnd,Point location) {
      Point origin=Point.Empty; Size size=Frame.Size;
      Blend blend=new Blend{opacity=255,format=1};
      if(!UpdateLayeredWindow(hwnd,IntPtr.Zero,ref location,ref size,dc,ref origin,0,ref blend,2))throw new Win32Exception();
    }
    public void Dispose() {
      if(Frame!=null){Frame.Dispose();Frame=null;}
      if(previous!=IntPtr.Zero&&previous!=new IntPtr(-1)){SelectObject(dc,previous);previous=IntPtr.Zero;}
      if(dib!=IntPtr.Zero){DeleteObject(dib);dib=IntPtr.Zero;}
      if(dc!=IntPtr.Zero){DeleteDC(dc);dc=IntPtr.Zero;}
    }
  }

  internal enum Motion { Idle,Work,Greet,Jump,Sway,Drag }
  internal struct Pose {
    public float x,y,angle;
  }
  internal sealed class Art : IDisposable {
    public Bitmap Atlas,Effects,Balloon;
    private readonly Pose[,] motion=new Pose[6,128];
    private static Bitmap Load(string folder,string name,int width,int height) {
      Bitmap b=new Bitmap(Path.Combine(folder,name));
      if(b.Width==width&&b.Height==height)return b;
      b.Dispose();throw new InvalidDataException("Unexpected pet asset dimensions.");
    }
    public Art(string folder) {
      try{
        Atlas=Load(folder,"portraits.png",224*21,256);
        Effects=Load(folder,"pet-fx.png",384,288);
        Balloon=Load(folder,"pet-balloon.png",488,158);
        using(Bitmap lut=Load(folder,"pet-motion.png",128,6)){
          for(int y=0;y<6;y++)for(int x=0;x<128;x++){
            Color c=lut.GetPixel(x,y);
            motion[y,x]=new Pose{x=(c.R-128)*12f/127f,y=(c.G-128)*42f/127f,angle=(c.B-128)*12f/127f};
          }
        }
      }catch{Dispose();throw;}
    }
    public Pose Sample(Motion row,double phase) {
      double pos=Math.Max(0,Math.Min(1,phase))*127;
      int i=(int)pos,j=Math.Min(127,i+1);float f=(float)(pos-i);
      Pose a=motion[(int)row,i],b=motion[(int)row,j];
      return new Pose{x=a.x+(b.x-a.x)*f,y=a.y+(b.y-a.y)*f,angle=a.angle+(b.angle-a.angle)*f};
    }
    public void Dispose(){if(Atlas!=null)Atlas.Dispose();if(Effects!=null)Effects.Dispose();if(Balloon!=null)Balloon.Dispose();}
  }

  internal sealed class PetWindow : Form {
    private readonly Art art;
    private readonly StreamWriter writer;
    private readonly Stopwatch clock=Stopwatch.StartNew();
    private readonly object inbox=new object();
    private readonly System.Windows.Forms.Timer tick=new System.Windows.Forms.Timer();
    private readonly ContextMenuStrip menu=new ContextMenuStrip();
    private readonly ToolStripMenuItem quietItem;
    private Packet queued,current=Waiting();
    private volatile bool inputEnded;
    private Layer layer;
    private Bitmap sprite;
    private int spriteIndex=-1,paintedRevision,pressRevision,lastJump,lastCheer=-1,helloIndex,landingIndex;
    private bool initialized,firstPacket=true,hovering,pressed,dragging,pressedBubble,motionAllowed=true,faceLeft;
    private bool paintedBubble,paintedLine,paintedContrast;
    private Point anchor,pressCursor,pressAnchor,foot;
    private Rectangle area,bubble,badge;
    private Size viewSize;
    private Point viewLocation;
    private float scale=1;
    private Font titleFont,speechFont;
    private long lastInput,checkDisplay,hoverUntil,speechEnd,gestureStart=-1;
    private int gestureDuration;
    private string line="";
    private Motion gesture;
    private readonly ImageAttributes images=new ImageAttributes();

    [DllImport("user32.dll")] private static extern bool SystemParametersInfo(uint action,uint param,ref int value,uint flags);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromPoint(Point pt,uint flags);
    [DllImport("shcore.dll")] private static extern int GetDpiForMonitor(IntPtr mon,int type,out uint x,out uint y);
    public static void EnableDpi(){
      try{if(SetProcessDpiAwarenessContext(new IntPtr(-4)))return;}catch(EntryPointNotFoundException){}
      SetProcessDPIAware();
    }
    private static Packet Waiting(){return new Packet{version=1,index=0,seed="00000000",model="等待主模型回执",kind="wait",label="等待团队",speech="我来占个小角落。开工时我们一起。"};}
    private static bool Attention(string kind){return kind=="ask"||kind=="issue"||kind=="retry"||kind=="stale"||kind=="offline"||kind=="unknown";}
    private static int Clamp(int value,int low,int high){return Math.Max(low,Math.Min(value,Math.Max(low,high)));}
    private int S(float value){return (int)Math.Round(value*scale);}
    private static float DisplayScale(Point at){
      try{
        uint x,y;
        if(GetDpiForMonitor(MonitorFromPoint(at,2),0,out x,out y)==0 && x>=72 && x<=384)return x/96f;
      }catch(EntryPointNotFoundException){}catch(DllNotFoundException){}
      using(Graphics g=Graphics.FromHwnd(IntPtr.Zero))return Math.Max(.75f,Math.Min(4f,g.DpiX/96f));
    }
    protected override bool ShowWithoutActivation{get{return true;}}
    protected override CreateParams CreateParams{get{CreateParams p=base.CreateParams;p.ExStyle|=0x08000000|0x00000080|0x00080000;return p;}}
    protected override void WndProc(ref Message message){
      if(message.Msg==0x21){message.Result=new IntPtr(3);return;}
      base.WndProc(ref message);
    }
    protected override void OnPaintBackground(PaintEventArgs e){}
    protected override void OnPaint(PaintEventArgs e){}

    public PetWindow(Art assets,StreamWriter output){
      art=assets;writer=output;Text="TeamAgent 主代理桌宠";AccessibleName=Text;ShowInTaskbar=false;
      FormBorderStyle=FormBorderStyle.None;AutoScaleMode=AutoScaleMode.None;
      StartPosition=FormStartPosition.Manual;TopMost=true;
      images.SetWrapMode(WrapMode.TileFlipXY);
      menu.Items.Add("回到协作舱",null,delegate{Send("show");});
      menu.Items.Add("跳一下",null,delegate{Act(Motion.Jump);});
      menu.Items.Add("摇一摇",null,delegate{Act(Motion.Sway);});
      menu.Items.Add("打个招呼",null,delegate{Act(Motion.Greet);});
      quietItem=(ToolStripMenuItem)menu.Items.Add("安静模式",null,delegate{Send(current.quiet?"normal":"quiet");});
      menu.Items.Add("回到右下角",null,delegate{SnapToCorner();SavePosition();Render();});
      menu.Items.Add("收起桌宠",null,delegate{Send("hide");Close();});
      tick.Interval=100;tick.Tick+=delegate{Step();};
      SnapToCorner();SetBounds(viewLocation.X,viewLocation.Y,viewSize.Width,viewSize.Height);
      Shown+=delegate{
        initialized=true;Render();lastInput=clock.ElapsedMilliseconds;Send("ready");
        Thread reader=new Thread(ReadInput);reader.IsBackground=true;reader.Start();tick.Start();
      };
      FormClosed+=delegate{tick.Stop();};
    }
    private void SnapToCorner(){
      Point cursor=Cursor.Position;Rectangle wa=Screen.FromPoint(cursor).WorkingArea;
      float dpi=DisplayScale(cursor);
      Place(new Point(wa.Right-(int)(86*dpi),wa.Bottom-(int)(12*dpi)),cursor);
    }
    private void Place(Point desired,Point screenPoint){
      Rectangle work=Screen.FromPoint(screenPoint).WorkingArea;
      float dpi=DisplayScale(screenPoint);
      bool scaleChanged=titleFont==null||Math.Abs(dpi-scale)>.01;
      scale=dpi;
      if(scaleChanged){
        if(titleFont!=null)titleFont.Dispose();if(speechFont!=null)speechFont.Dispose();
        titleFont=new Font("Microsoft YaHei UI",12.3f*scale,FontStyle.Bold,GraphicsUnit.Pixel);
        speechFont=new Font("Microsoft YaHei UI",13.0f*scale,FontStyle.Regular,GraphicsUnit.Pixel);
      }
      area=work;
      anchor=new Point(Clamp(desired.X,area.Left+S(83),area.Right-S(83)),Clamp(desired.Y,area.Top+S(203),area.Bottom-S(10)));
      Rectangle motionArea=new Rectangle(anchor.X-S(89),anchor.Y-S(208),S(178),S(218));
      int bw=Math.Min(S(244),area.Width), bh=Math.Min(S(79),area.Height);
      int left=anchor.X-S(50)-bw;
      faceLeft=left>=area.Left;
      int bx=Clamp(faceLeft?left:anchor.X+S(49),area.Left,area.Right-bw);
      int by=Clamp(anchor.Y-S(175),area.Top,area.Bottom-bh);
      Rectangle speechArea=new Rectangle(bx,by,bw,bh);
      Rectangle view=Rectangle.Intersect(Rectangle.Union(motionArea,speechArea),area);
      if(view.Width<=0||view.Height<=0)return;
      viewLocation=view.Location;viewSize=view.Size;
      foot=new Point(anchor.X-view.X,anchor.Y-view.Y);
      bubble=new Rectangle(speechArea.X-view.X,speechArea.Y-view.Y,bw,bh);
      badge=new Rectangle(foot.X+S(45),foot.Y-S(141),S(19),S(19));
    }
    private void SavePosition(){
      Send("position:"+anchor.X.ToString(CultureInfo.InvariantCulture)+","+anchor.Y.ToString(CultureInfo.InvariantCulture));
    }
    private void Send(string verb){try{writer.WriteLine(verb);writer.Flush();}catch(IOException){inputEnded=true;}}
    private void ReadInput(){
      try{
        JavaScriptSerializer serializer=new JavaScriptSerializer{MaxJsonLength=2048,RecursionLimit=4};
        using(var input=new StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false),false,1024)){
          StringBuilder lineBuffer=new StringBuilder();bool tooLong=false;int ch;
          while((ch=input.Read())>=0){
            if(ch!=10){if(ch!=13){if(lineBuffer.Length<2048)lineBuffer.Append((char)ch);else tooLong=true;}continue;}
            if(!tooLong)try{
              Packet p=serializer.Deserialize<Packet>(lineBuffer.ToString());
              if(p!=null&&p.version==1&&p.rev>=0&&p.index>=0&&p.index<21&&p.seed!=null&&p.seed.Length==8&&
                p.model!=null&&p.model.Length<=50&&p.kind!=null&&p.kind.Length<=20&&p.label!=null&&p.label.Length<=40&&
                p.speech!=null&&p.speech.Length<=150&&p.jump>=0){lock(inbox){queued=p;}}
            }catch(ArgumentException){}catch(InvalidOperationException){}
            lineBuffer.Length=0;tooLong=false;
          }
        }
      }catch(IOException){}finally{inputEnded=true;}
    }
    private void Say(string words,int duration){line=words;speechEnd=clock.ElapsedMilliseconds+duration;}
    private void Act(Motion action){
      gesture=action;gestureStart=clock.ElapsedMilliseconds;
      if(action==Motion.Jump){gestureDuration=1050;Say("嘿咻！落地给你打个满分。",2700);}
      else if(action==Motion.Sway){gestureDuration=1600;Say("借我两拍，左摇摇、右摇摇。",2600);}
      else{
        gestureDuration=950;
        string[] greetings={"碰个手！我在这儿。","嗨，又见面啦。","收到一枚戳戳，还你一个招手。"};
        Say(greetings[helloIndex],2600);helloIndex=(helloIndex+1)%greetings.Length;
      }
      tick.Interval=30;Render();
    }
    private static string Arrival(string kind){
      switch(kind){
        case "ask":return "举手！这一小步需要你来决定。";
        case "verified":return "验收盖章！这一单有记录可查。";
        case "work":return "开工啦，我帮你守着进度。";
        case "review":return "校对时间，咱们等复核回执。";
        case "ended":case "solo":return "这一轮收工啦。会话记录还在。";
        default:return "";
      }
    }
    private void Receive(Packet next,long now){
      bool first=firstPacket;firstPacket=false;lastInput=now;
      if(first && next.left.HasValue && next.top.HasValue &&
          Math.Abs((long)next.left.Value)<=100000 && Math.Abs((long)next.top.Value)<=100000){
        Point saved=new Point(next.left.Value,next.top.Value);Place(saved,saved);
      }
      bool newModel=current.seed!=next.seed;
      bool newKind=current.kind!=next.kind;
      bool quietChanged=current.quiet!=next.quiet;
      bool userGesture=next.jump!=lastJump && next.jump>0;
      bool verified=lastCheer>=0&&lastCheer!=next.cheer&&next.kind=="verified";
      lastJump=next.jump;lastCheer=next.cheer;
      if(newModel){gestureStart=-1;speechEnd=0;line="";}
      if(newKind||quietChanged){speechEnd=0;line="";}
      current=next;quietItem.Checked=next.quiet;
      if(newKind && !next.quiet && !first && gestureStart<0){
        string arrival=Arrival(next.kind);
        if(arrival.Length>0)Say(arrival,2600);
      }
      if(verified&&!next.quiet&&motionAllowed&&gestureStart<0){
        gesture=Motion.Sway;gestureDuration=1300;gestureStart=now;Say("验收盖章！复核回执也到齐啦。",2600);
      }
      if(userGesture)Act(next.action=="dance"?Motion.Sway:next.action=="wave"?Motion.Greet:Motion.Jump);
      AccessibleDescription=next.model+"，"+next.label+"。"+next.speech;
    }
    private void Step(){
      if(inputEnded){Close();return;}
      long now=clock.ElapsedMilliseconds;
      Packet next;lock(inbox){next=queued;queued=null;}
      bool changed=next!=null&&(firstPacket||next.rev!=current.rev||next.index!=current.index||
        next.seed!=current.seed||next.kind!=current.kind||next.label!=current.label||
        next.speech!=current.speech||next.model!=current.model||next.quiet!=current.quiet);
      if(next!=null)Receive(next,now);
      if(now-lastInput>45000){Close();return;}
      if(now-lastInput>16000&&current.kind!="stale"){
        Packet stale=Waiting();stale.quiet=current.quiet;stale.kind="stale";stale.label="连接暂停";stale.speech="等协作舱传来新的进度。";
        current=stale;gestureStart=-1;line="";speechEnd=0;AccessibleDescription=stale.label;changed=true;
      }
      if(now>=checkDisplay){
        int pref=1;bool allowed=!SystemParametersInfo(0x1042,0,ref pref,0)||pref!=0;
        if(allowed!=motionAllowed){motionAllowed=allowed;changed=true;}
        if(!dragging && (Screen.FromPoint(anchor).WorkingArea!=area||Math.Abs(DisplayScale(anchor)-scale)>.01)){
          Place(anchor,anchor);changed=true;
        }
        checkDisplay=now+1700;
      }
      if(gestureStart>=0 && now-gestureStart>=gestureDuration){gestureStart=-1;changed=true;}
      tick.Interval=gestureStart>=0||dragging?30:current.quiet||!motionAllowed?240:95;
      if(changed||gestureStart>=0||dragging||motionAllowed&&!current.quiet||
         ShowBubble(now)!=paintedBubble||(now<speechEnd)!=paintedLine||SystemInformation.HighContrast!=paintedContrast)Render();
    }
    private bool ShowBubble(long now){return hovering||dragging||now<hoverUntil||now<speechEnd;}
    private bool IsBubble(Point p){return ShowBubble(clock.ElapsedMilliseconds)&&bubble.Contains(p);}
    protected override void OnMouseEnter(EventArgs e){base.OnMouseEnter(e);hovering=true;hoverUntil=0;Render();}
    protected override void OnMouseLeave(EventArgs e){
      base.OnMouseLeave(e);hovering=false;
      if(!dragging)hoverUntil=clock.ElapsedMilliseconds+850;
      Render();
    }
    protected override void OnMouseDown(MouseEventArgs e){
      base.OnMouseDown(e);
      if(e.Button!=MouseButtons.Left)return;
      pressed=true;dragging=false;pressCursor=Cursor.Position;pressAnchor=anchor;
      pressedBubble=IsBubble(e.Location)||badge.Contains(e.Location)&&Attention(current.kind);
      pressRevision=paintedRevision;Capture=true;
    }
    protected override void OnMouseMove(MouseEventArgs e){
      base.OnMouseMove(e);
      if(!pressed||pressedBubble)return;
      Point cursor=Cursor.Position;int dx=cursor.X-pressCursor.X,dy=cursor.Y-pressCursor.Y;
      if(!dragging){
        Size threshold=SystemInformation.DragSize;
        if(Math.Abs(dx)<Math.Max(3,threshold.Width/2)&&Math.Abs(dy)<Math.Max(3,threshold.Height/2))return;
        dragging=true;gestureStart=-1;Say("出发！松开鼠标，我就在这儿落脚。",1700);
      }
      Place(new Point(pressAnchor.X+dx,pressAnchor.Y+dy),cursor);Render();
    }
    protected override void OnMouseCaptureChanged(EventArgs e){
      base.OnMouseCaptureChanged(e);
      if(!Capture&&pressed){if(dragging)SavePosition();pressed=false;dragging=false;}
    }
    protected override void OnMouseUp(MouseEventArgs e){
      base.OnMouseUp(e);
      if(e.Button==MouseButtons.Right){menu.Show(this,e.Location);return;}
      if(e.Button!=MouseButtons.Left||!pressed)return;
      bool moved=dragging,open=pressedBubble;
      pressed=false;dragging=false;Capture=false;
      if(moved){SavePosition();Say((landingIndex++%2)==0?"新位置收到！我就在这儿陪你。":"搬家成功！这儿视野真好。",2450);Render();}
      else if(open){
        if(IsBubble(e.Location)||badge.Contains(e.Location))Send("open:"+pressRevision.ToString(CultureInfo.InvariantCulture));
      }else Act(Motion.Greet);
    }

    private Motion GetPose(long now,out Pose pose,out double phase,out bool explicitAction){
      explicitAction=gestureStart>=0;
      Motion type;
      if(dragging){type=Motion.Drag;phase=(now%1350)/1350.0;explicitAction=false;}
      else if(explicitAction){type=gesture;phase=Math.Min(1,(now-gestureStart)/(double)gestureDuration);}
      else{
        bool work=current.kind=="work"||current.kind=="review"||current.kind=="retry";
        type=work?Motion.Work:Motion.Idle;
        int period=work?1850:4000;
        phase=(now%period)/(double)period;
      }
      pose=(explicitAction||(motionAllowed&&!current.quiet))?art.Sample(type,phase):new Pose();
      if(explicitAction&&!motionAllowed){pose.x*=.45f;pose.y*=.45f;pose.angle*=.45f;}
      return type;
    }
    private void DrawEffect(Graphics g,int row,double phase,float left,float top,float size){
      int frame=Clamp((int)(phase*4),0,3);
      g.DrawImage(art.Effects,new Rectangle(S(left),S(top),S(size),S(size)),frame*96,row*96,96,96,GraphicsUnit.Pixel,images);
    }
    private void DrawPortrait(Graphics g,long now){
      if(spriteIndex!=current.index){
        if(sprite!=null)sprite.Dispose();
        sprite=art.Atlas.Clone(new Rectangle(current.index*224,0,224,256),PixelFormat.Format32bppPArgb);spriteIndex=current.index;
      }
      Pose pose;double phase;bool manual;Motion motion=GetPose(now,out pose,out phase,out manual);
      GraphicsState gs=g.Save();
      g.TranslateTransform(foot.X,foot.Y);
      if(manual&&motion==Motion.Jump && phase>.56)DrawEffect(g,0,(phase-.56)/.44,-43,-60,86);
      if((manual&&motion!=Motion.Jump)||dragging)DrawEffect(g,motion==Motion.Sway?2:1,phase,32,-148,50);
      g.TranslateTransform(scale*pose.x,scale*pose.y);
      g.RotateTransform(pose.angle);
      float squash=motion==Motion.Jump?Math.Min(.065f,Math.Max(0,pose.y)*.017f):0;
      g.ScaleTransform(1+squash,1-squash);
      Rectangle dest=new Rectangle(-S(69),-S(158),S(138),S(158));
      // An almost transparent interior makes small gaps in clothing easy to grab without
      // taking mouse input in the transparent space around the figure.
      using(var grip=new SolidBrush(Color.FromArgb(1,50,55,60)))g.FillEllipse(grip,-S(26),-S(121),S(52),S(107));
      g.DrawImage(sprite,dest,0,0,224,256,GraphicsUnit.Pixel,images);
      g.Restore(gs);
    }
    private void DrawBubble(Graphics g,long now){
      bool hc=SystemInformation.HighContrast;
      GraphicsState gs=g.Save();
      g.TranslateTransform(bubble.Left,bubble.Top);g.ScaleTransform(bubble.Width/244f,bubble.Height/79f);
      if(!faceLeft){g.TranslateTransform(244,0);g.ScaleTransform(-1,1);}
      if(hc){
        using(GraphicsPath shape=new GraphicsPath()){
          shape.AddArc(4,3,16,16,180,90);shape.AddArc(210,3,16,16,270,90);
          shape.AddLine(226,35,226,42);shape.AddLine(226,42,241,58);shape.AddLine(241,58,226,54);
          shape.AddArc(210,56,16,16,0,90);shape.AddArc(4,56,16,16,90,90);shape.CloseFigure();
          g.FillPath(SystemBrushes.Window,shape);g.DrawPath(SystemPens.WindowText,shape);
        }
      }else g.DrawImage(art.Balloon,new Rectangle(0,0,244,79),0,0,488,158,GraphicsUnit.Pixel,images);
      g.Restore(gs);
      int margin=faceLeft?15:30;
      RectangleF head=new RectangleF(bubble.Left+S(margin),bubble.Top+S(8),S(202),S(20));
      RectangleF body=new RectangleF(head.Left,bubble.Top+S(30),head.Width,S(39));
      using(StringFormat format=new StringFormat()){
        format.Trimming=StringTrimming.EllipsisCharacter;format.FormatFlags=StringFormatFlags.NoWrap;
        using(var titleInk=new SolidBrush(hc?SystemColors.WindowText:Color.FromArgb(58,55,76)))
        using(var bodyInk=new SolidBrush(hc?SystemColors.WindowText:Color.FromArgb(45,44,59))){
          g.DrawString(current.model+" · "+current.label,titleFont,titleInk,head,format);
          format.FormatFlags=StringFormatFlags.LineLimit;
          g.DrawString(now<speechEnd&&line.Length>0?line:current.speech,speechFont,bodyInk,body,format);
        }
      }
    }
    private void Render(){
      if(!initialized||IsDisposed||Disposing||!IsHandleCreated||viewSize.Width==0)return;
      if(layer==null||layer.Frame.Size!=viewSize){
        if(layer!=null)layer.Dispose();layer=new Layer(viewSize);
      }
      long now=clock.ElapsedMilliseconds;
      using(Graphics g=Graphics.FromImage(layer.Frame)){
        g.CompositingMode=CompositingMode.SourceCopy;g.Clear(Color.Transparent);
        g.CompositingMode=CompositingMode.SourceOver;g.SmoothingMode=SmoothingMode.AntiAlias;
        g.InterpolationMode=InterpolationMode.HighQualityBicubic;g.PixelOffsetMode=PixelOffsetMode.Half;
        g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
        DrawPortrait(g,now);
        if(Attention(current.kind)||current.kind=="verified"){
          using(var b=new SolidBrush(SystemInformation.HighContrast?SystemColors.Highlight:current.kind=="verified"?Color.FromArgb(44,109,83):Color.FromArgb(131,74,54)))g.FillEllipse(b,badge);
          using(StringFormat fmt=new StringFormat{Alignment=StringAlignment.Center,LineAlignment=StringAlignment.Center})
            g.DrawString(current.kind=="ask"?"?":current.kind=="verified"?"✓":"!",titleFont,SystemInformation.HighContrast?SystemBrushes.HighlightText:Brushes.White,(RectangleF)badge,fmt);
        }
        if(ShowBubble(now))DrawBubble(g,now);
      }
      layer.Present(Handle,viewLocation);paintedRevision=current.rev;
      paintedBubble=ShowBubble(now);paintedLine=now<speechEnd;paintedContrast=SystemInformation.HighContrast;
    }
    protected override void Dispose(bool disposing){
      if(disposing){
        initialized=false;tick.Dispose();menu.Dispose();images.Dispose();
        if(sprite!=null)sprite.Dispose();if(layer!=null)layer.Dispose();
        if(titleFont!=null)titleFont.Dispose();if(speechFont!=null)speechFont.Dispose();
      }
      base.Dispose(disposing);
    }
  }
  internal static class Program{
    [STAThread] private static int Main(){
      using(var gate=new Mutex(false,@"Local\TeamAgentStudio.PrimaryPet.v1")){
        bool owner;try{owner=gate.WaitOne(0);}catch(AbandonedMutexException){owner=true;}if(!owner)return 3;
        try{
          PetWindow.EnableDpi();Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
          using(var art=new Art(AppDomain.CurrentDomain.BaseDirectory))
          using(var output=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)))
          using(var window=new PetWindow(art,output)){Application.Run(window);return 0;}
        }catch(Exception){return 4;}finally{gate.ReleaseMutex();}
      }
    }
  }
}

