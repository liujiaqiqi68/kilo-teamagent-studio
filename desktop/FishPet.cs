using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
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
  }
  internal sealed class PetWindow : Form {
    // A key close to the ink colour keeps the antialiased rim neutral on bright and dark windows.
    private static readonly Color MaskColor = Color.FromArgb(32,44,51);
    private readonly Bitmap atlas;
    private readonly Font uiFont=new Font("Microsoft YaHei UI",9f,FontStyle.Regular,GraphicsUnit.Point);
    private readonly Stopwatch time=Stopwatch.StartNew();
    private readonly object inbox=new object();
    private readonly StreamWriter writer;
    private readonly System.Windows.Forms.Timer tick=new System.Windows.Forms.Timer();
    private readonly ContextMenuStrip menu=new ContextMenuStrip();
    private readonly ToolStripMenuItem quietItem;
    private readonly string displayName;
    private volatile bool inputEnded;
    private Packet queued, current=Waiting();
    private Region mask;
    private string maskKey="", greeting="";
    private long lastInput,gestureEnd,speechEnd,anchorDue,hoverUntil;
    private int cheer=-1,offset=0,oldScale=0,paintedRevision=0;
    private bool hovering,smiling;
    private float scale=1;
    private Rectangle portrait,bubble,badge;

    [DllImport("user32.dll")] private static extern bool SystemParametersInfo(uint action,uint param,ref int value,uint flags);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    public static void EnableDpi(){try{if(SetProcessDpiAwarenessContext(new IntPtr(-4)))return;}catch(EntryPointNotFoundException){}SetProcessDPIAware();}
    private static bool SystemMotion(){int on=1;return !SystemParametersInfo(0x1042,0,ref on,0)||on!=0;}
    private static Packet Waiting(){return new Packet{version=1,index=0,seed="00000000",model="等待主模型回执",kind="wait",label="等待团队",speech="悬停看进度，轻点角色打招呼。"};}
    private static bool Urgent(string k){return k=="ask"||k=="issue"||k=="stale"||k=="offline"||k=="switch"||k=="unknown"||k=="retry";}
    protected override bool ShowWithoutActivation {get{return true;}}
    protected override CreateParams CreateParams {get{CreateParams p=base.CreateParams;p.ExStyle|=0x08000000|0x00000080;return p;}}
    protected override void WndProc(ref Message m){
      if(m.Msg==0x21){m.Result=new IntPtr(3);return;} // MA_NOACTIVATE
      base.WndProc(ref m);
    }
    private int S(int v){return (int)Math.Round(v*scale);}
    public PetWindow(Bitmap image,StreamWriter stdout){
      atlas=image;writer=stdout;
      Text="TeamAgent 主代理桌宠";AccessibleName=Text;Font=uiFont;ShowInTaskbar=false;FormBorderStyle=FormBorderStyle.None;
      AutoScaleMode=AutoScaleMode.None;StartPosition=FormStartPosition.Manual;TopMost=true;BackColor=MaskColor;TransparencyKey=MaskColor;DoubleBuffered=true;
      displayName=Screen.FromPoint(Cursor.Position).DeviceName;
      menu.Items.Add("回到协作舱",null,delegate{Send("show");});
      menu.Items.Add("跳一下",null,delegate{Greet(true);});
      quietItem=(ToolStripMenuItem)menu.Items.Add("安静模式",null,delegate{Send(current.quiet?"normal":"quiet");});
      menu.Items.Add("收起桌宠",null,delegate{Send("hide");Close();});
      menu.Closed+=delegate{hovering=Region!=null&&Region.IsVisible(PointToClient(Cursor.Position));RefreshShape();};
      tick.Interval=200;tick.Tick+=delegate{Step();};
      Shown+=delegate{
        AnchorAtCorner();RefreshShape();Send("ready");lastInput=time.ElapsedMilliseconds;
        Thread reader=new Thread(ReadInput);reader.IsBackground=true;reader.Start();tick.Start();
      };
      FormClosed+=delegate{tick.Stop();};
      AnchorAtCorner();RefreshShape();
    }
    private void Send(string verb){try{writer.WriteLine(verb);writer.Flush();}catch(IOException){inputEnded=true;}}
    private void ReadInput(){
      try{
        var serializer=new JavaScriptSerializer{MaxJsonLength=2048,RecursionLimit=4};
        using(var input=new StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false),false,1024)){
          StringBuilder line=new StringBuilder();bool tooLong=false;int n;
          while((n=input.Read())>=0){
            if(n!=10){if(n!=13){if(line.Length<2048)line.Append((char)n);else tooLong=true;}continue;}
            if(!tooLong)try{
              Packet v=serializer.Deserialize<Packet>(line.ToString());
              if(v!=null && v.version==1 && v.rev>=0 && v.index>=0 && v.index<21 && v.seed!=null && v.seed.Length==8 &&
                 v.model!=null && v.model.Length<=50 && v.kind!=null && v.kind.Length<=20 && v.label!=null &&
                 v.label.Length<=40 && v.speech!=null && v.speech.Length<=150){lock(inbox){queued=v;}}
            }catch(ArgumentException){}catch(InvalidOperationException){}
            line.Length=0;tooLong=false;
          }
        }
      }catch(IOException){}finally{inputEnded=true;}
    }
    private void AnchorAtCorner(){
      Screen screen=Screen.PrimaryScreen;
      foreach(var s in Screen.AllScreens)if(s.DeviceName==displayName){screen=s;break;}
      if(screen==null)return;
      using(var g=CreateGraphics())scale=Math.Max(1f,Math.Min(3f,g.DpiX/96f));
      ClientSize=new Size(S(304),S(227));
      Rectangle wa=screen.WorkingArea;Location=new Point(wa.Right-Width-S(12),wa.Bottom-Height-S(9));
      portrait=new Rectangle(S(150),S(62),S(138),S(158));bubble=new Rectangle(S(3),S(1),S(295),S(55));
      badge=new Rectangle(S(275),S(79),S(18),S(18));
      if(oldScale!=S(100)){oldScale=S(100);maskKey="";}
    }
    private bool ShowBubble(){long now=time.ElapsedMilliseconds;return hovering||hoverUntil>now||speechEnd>now;}
    private void Greet(bool dance){
      long now=time.ElapsedMilliseconds;
      greeting=Urgent(current.kind)?"我守着这一步。"+current.speech:dance?"一起摇一摇。":"碰个手，我在。";
      speechEnd=now+1800;
      if(!Urgent(current.kind)&&!current.quiet&&SystemMotion())gestureEnd=now+(dance?1050:600);
      Step();RefreshShape();
    }
    private void Step(){
      if(inputEnded){Close();return;}
      long now=time.ElapsedMilliseconds;
      Packet next=null;lock(inbox){next=queued;queued=null;}
      bool changed=false;
      if(next!=null){
        lastInput=now;
        changed=next.rev!=current.rev||next.index!=current.index||next.seed!=current.seed||next.kind!=current.kind||next.quiet!=current.quiet||next.model!=current.model||next.label!=current.label||next.speech!=current.speech;
        if(changed){greeting="";speechEnd=0;if(Urgent(next.kind)||next.quiet||next.seed!=current.seed)gestureEnd=0;}
        if(cheer>=0 && next.cheer!=cheer && next.kind=="verified" && !next.quiet && SystemMotion())gestureEnd=now+1050;
        cheer=next.cheer;current=next;quietItem.Checked=current.quiet;
        if(changed)AccessibleDescription=current.model+"，"+current.label+"。"+current.speech;
      }
      if(now-lastInput>45000){Close();return;}
      if(now-lastInput>16000 && current.kind!="stale"){
        bool wasQuiet=current.quiet;current=Waiting();current.quiet=wasQuiet;quietItem.Checked=wasQuiet;
        current.kind="stale";current.label="连接暂停";current.speech="等协作舱发来新状态。";AccessibleDescription=current.label+"。"+current.speech;
        gestureEnd=0;greeting="";speechEnd=0;changed=true;
      }
      if(now>=anchorDue){AnchorAtCorner();anchorDue=now+1800;changed=true;}
      bool active=gestureEnd>now&&!current.quiet;int dy=active?(int)(-Math.Abs(Math.Sin((gestureEnd-now)/115.0))*S(5)):0;
      if(smiling!=active||offset!=dy){smiling=active;offset=dy;changed=true;}
      if(speechEnd!=0&&speechEnd<=now){speechEnd=0;greeting="";changed=true;}
      if(hoverUntil!=0&&hoverUntil<=now){hoverUntil=0;changed=true;}
      tick.Interval=active?45:200;
      if(changed)RefreshShape();
    }
    private void RefreshShape(){
      if(IsDisposed||atlas==null)return;
      string key=current.index+"/"+smiling+"/"+portrait.Width;
      if(key!=maskKey){
        if(mask!=null)mask.Dispose();
        using(var path=new GraphicsPath()){
          int sx=current.index*224;
          for(int y=0;y<128;y++){
            int first=-1;
            for(int x=0;x<=112;x++){
              bool visible=x<112&&atlas.GetPixel(sx+2*x,2*y).A>70;
              if(visible && first<0)first=x;
              if(!visible && first>=0){path.AddRectangle(new RectangleF(portrait.X+first*portrait.Width/112f-1,portrait.Y+y*portrait.Height/128f-1,(x-first)*portrait.Width/112f+2,portrait.Height/128f+2));first=-1;}
            }
          }
          path.FillMode=FillMode.Winding;mask=new Region(path);
        }
        maskKey=key;
      }
      Region r=mask.Clone();r.Translate(0,offset);
      if(Urgent(current.kind)||current.kind=="verified")r.Union(badge);
      if(ShowBubble())r.Union(bubble);
      Region prior=Region;Region=r;if(prior!=null)prior.Dispose();Invalidate();
    }
    protected override void OnMouseEnter(EventArgs e){base.OnMouseEnter(e);hovering=true;hoverUntil=0;RefreshShape();}
    protected override void OnMouseLeave(EventArgs e){base.OnMouseLeave(e);hovering=false;hoverUntil=time.ElapsedMilliseconds+450;RefreshShape();}
    protected override void OnMouseUp(MouseEventArgs e){
      base.OnMouseUp(e);
      if(e.Button==MouseButtons.Right){menu.Show(this,e.Location);return;}
      if(e.Button!=MouseButtons.Left)return;
      if(ShowBubble()&&bubble.Contains(e.Location))Send("open:"+paintedRevision.ToString(System.Globalization.CultureInfo.InvariantCulture));else Greet(false);
    }
    protected override void OnPaint(PaintEventArgs e){
      base.OnPaint(e);Graphics g=e.Graphics;g.Clear(MaskColor);g.SmoothingMode=SmoothingMode.AntiAlias;
      g.InterpolationMode=InterpolationMode.HighQualityBicubic;
      var dest=portrait;dest.Offset(0,offset);
      g.DrawImage(atlas,dest,new Rectangle(current.index*224,0,224,256),GraphicsUnit.Pixel);
      bool contrast=SystemInformation.HighContrast;
      if(Urgent(current.kind)||current.kind=="verified"){
        using(var b=new SolidBrush(contrast?SystemColors.Highlight:current.kind=="verified"?Color.FromArgb(41,102,81):Color.FromArgb(110,67,47)))g.FillEllipse(b,badge);
        TextRenderer.DrawText(g,current.kind=="verified"?"✓":current.kind=="ask"?"?":"!",Font,badge,Color.White,TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPadding);
      }
      if(ShowBubble()){
        paintedRevision=current.rev;
        Color bg=contrast?SystemColors.Window:Color.FromArgb(253,249,233),fg=contrast?SystemColors.WindowText:Color.FromArgb(36,66,62);
        int rad=S(12);using(var outline=new GraphicsPath()){
          outline.AddArc(bubble.Left,bubble.Top,rad,rad,180,90);outline.AddArc(bubble.Right-rad-1,bubble.Top,rad,rad,270,90);
          outline.AddArc(bubble.Right-rad-1,bubble.Bottom-rad-1,rad,rad,0,90);outline.AddArc(bubble.Left,bubble.Bottom-rad-1,rad,rad,90,90);outline.CloseFigure();
          using(var b=new SolidBrush(bg))g.FillPath(b,outline);g.DrawPath(SystemPens.ControlDark,outline);
        }
        string title=current.model+" · "+current.label;
        var titleRect=new Rectangle(bubble.X+S(7),bubble.Y+S(3),bubble.Width-S(13),S(19));
        var lineRect=new Rectangle(bubble.X+S(7),bubble.Y+S(23),bubble.Width-S(13),S(30));
        TextRenderer.DrawText(g,title,Font,titleRect,fg,TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix|TextFormatFlags.NoPadding);
        TextRenderer.DrawText(g,greeting.Length>0?greeting:current.speech,Font,lineRect,fg,TextFormatFlags.WordBreak|TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix|TextFormatFlags.NoPadding);
      }
    }
    protected override void Dispose(bool disposing){if(disposing){tick.Dispose();menu.Dispose();if(mask!=null)mask.Dispose();uiFont.Dispose();}base.Dispose(disposing);}
  }
  internal static class Program{
    [STAThread] private static int Main(){
      using(var gate=new Mutex(false,@"Local\TeamAgentStudio.PrimaryPet.v1")){
        bool owner;try{owner=gate.WaitOne(0);}catch(AbandonedMutexException){owner=true;}if(!owner)return 3;
        try{
          PetWindow.EnableDpi();Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
          using(var atlas=new Bitmap(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"portraits.png")))
          using(var output=new StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false)))
          using(var window=new PetWindow(atlas,output)){
            if(atlas.Width!=21*224||atlas.Height!=256)return 4;
            Application.Run(window);return 0;
          }
        }catch(Exception){return 4;}finally{gate.ReleaseMutex();}
      }
    }
  }
}
