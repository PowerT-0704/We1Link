using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public static class NetworkObserver
{
    private const ushort IPv4 = 2;
    private const byte HardwareInterface = 1;
    private const byte FilterInterface = 2;
    private const byte NotMediaConnected = 16;
    private const byte EndPointInterface = 128;
    private const uint AdminDown = 2;
    private const uint MediaConnected = 1;
    private const uint MediaDisconnected = 2;
    private static readonly object Output = new object();
    private static string lastWiredLink;
    private static readonly Timer ChangeTimer = new Timer(_ => Publish(), null, Timeout.Infinite, Timeout.Infinite);
    // Network List Manager can finish identifying the network after DHCP.
    private static readonly Timer SettleTimer = new Timer(_ => Publish(), null, Timeout.Infinite, Timeout.Infinite);
    private static readonly NotifyCallback Notify = (context, row, kind) => ScheduleRefresh();
    private static readonly NotifyCallback InterfaceChanged = (context, row, kind) =>
    {
        if (row != IntPtr.Zero)
        {
            var header = (IpInterfaceHeader)Marshal.PtrToStructure(row, typeof(IpInterfaceHeader));
            lock (Output)
            {
                PublishWiredLink();
                if (header.Index > 0 && !HasPhysicalLink((int)header.Index))
                    Console.WriteLine("D\t" + header.Index.ToString(CultureInfo.InvariantCulture));
            }
        }
        ScheduleRefresh();
    };
    private static readonly List<IntPtr> Registrations = new List<IntPtr>();
    private static readonly Guid ManagerClass = new Guid("DCB00C01-570F-4A9B-8D69-199FDBA5723B");

    private static void ScheduleRefresh()
    {
        ChangeTimer.Change(120, Timeout.Infinite);
        SettleTimer.Change(850, Timeout.Infinite);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IpInterfaceHeader
    {
        public ushort Family;
        public ulong Luid;
        public uint Index;
    }

    [ComImport, Guid("DCB00007-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface INetworkConnectionEvents
    {
        void NetworkConnectionConnectivityChanged(Guid connectionId, uint connectivity);
        void NetworkConnectionPropertyChanged(Guid connectionId, uint flags);
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None)]
    public sealed class ConnectionEvents : INetworkConnectionEvents
    {
        public void NetworkConnectionConnectivityChanged(Guid connectionId, uint connectivity) { ScheduleRefresh(); }
        public void NetworkConnectionPropertyChanged(Guid connectionId, uint flags) { ScheduleRefresh(); }
    }

    [ComImport, Guid("DCB00000-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface INetworkListManager
    {
        void GetNetworks();
        void GetNetwork();
        IEnumNetworkConnections GetNetworkConnections();
    }

    [ComImport, Guid("DCB00006-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface IEnumNetworkConnections
    {
        void GetNewEnum();
        [PreserveSig] int Next(uint count, out INetworkConnection item, ref uint fetched);
    }

    [ComImport, Guid("DCB00005-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface INetworkConnection
    {
        INetwork GetNetwork();
        void IsConnectedToInternet();
        void IsConnected();
        void GetConnectivity();
        void GetConnectionId();
        Guid GetAdapterId();
    }

    [ComImport, Guid("DCB00002-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface INetwork
    {
        [return: MarshalAs(UnmanagedType.BStr)] string GetName();
        void SetName();
        void GetDescription();
        void SetDescription();
        Guid GetNetworkId();
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct InterfaceRow
    {
        public ulong Luid;
        public uint Index;
        public Guid AdapterId;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 257)] public string Alias;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 257)] public string Description;
        public uint AddressLength;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] PhysicalAddress;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] PermanentAddress;
        public uint Mtu, Type, TunnelType, MediaType, PhysicalMedium, AccessType, DirectionType;
        public byte Flags;
        public uint OperStatus, AdminStatus, MediaState;
        public Guid NetworkGuid;
        public uint ConnectionType;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 20)] public ulong[] Counters;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct InterfaceTable
    {
        public uint Count;
        public InterfaceRow First;
    }

    [DllImport("iphlpapi.dll")]
    private static extern uint GetIfTable2(out IntPtr table);
    [DllImport("iphlpapi.dll")]
    private static extern void FreeMibTable(IntPtr table);
    [DllImport("iphlpapi.dll")]
    private static extern uint GetIfEntry2(ref InterfaceRow row);

    private static bool IsPhysicalAdapter(InterfaceRow row)
    {
        return (row.Flags & (HardwareInterface | FilterInterface | EndPointInterface)) == HardwareInterface;
    }

    private static bool HasPhysicalLink(int index)
    {
        var row = new InterfaceRow { Index = (uint)index };
        return GetIfEntry2(ref row) == 0 && IsPhysicalAdapter(row) && row.MediaState == MediaConnected;
    }

    private static bool IsPhoneTether(string description)
    {
        return description.IndexOf("RNDIS", StringComparison.OrdinalIgnoreCase) >= 0 ||
            description.IndexOf("Remote NDIS", StringComparison.OrdinalIgnoreCase) >= 0 ||
            description.IndexOf("USB Tether", StringComparison.OrdinalIgnoreCase) >= 0 ||
            description.IndexOf("Android USB", StringComparison.OrdinalIgnoreCase) >= 0 ||
            description.IndexOf("Mobile Remote", StringComparison.OrdinalIgnoreCase) >= 0 ||
            description.IndexOf("Apple Mobile Device Ethernet", StringComparison.OrdinalIgnoreCase) >= 0;
    }

    private static string WiredLinkState(InterfaceRow row)
    {
        if (!IsPhysicalAdapter(row) || Medium((NetworkInterfaceType)row.Type) != "wired" ||
            IsPhoneTether(row.Description ?? "")) return "0";
        var status = (OperationalStatus)row.OperStatus;
        if (row.AdminStatus == AdminDown || status == OperationalStatus.NotPresent) return "0";
        // A cable can be connected before Windows has assigned an IPv4 address.
        if (row.MediaState == MediaConnected) return "1";
        if (row.MediaState == MediaDisconnected || (row.Flags & NotMediaConnected) != 0 || status == OperationalStatus.Down)
            return "0";
        return "?";
    }

    private static string ReadWiredLink()
    {
        IntPtr table;
        if (GetIfTable2(out table) != 0 || table == IntPtr.Zero) return "?";
        try
        {
            int offset = Marshal.OffsetOf(typeof(InterfaceTable), "First").ToInt32();
            int size = Marshal.SizeOf(typeof(InterfaceRow));
            int count = Marshal.ReadInt32(table);
            bool unknown = false;
            for (int index = 0; index < count; index++)
            {
                var row = (InterfaceRow)Marshal.PtrToStructure(IntPtr.Add(table, offset + index * size), typeof(InterfaceRow));
                string state = WiredLinkState(row);
                if (state == "1") return "1";
                if (state == "?") unknown = true;
            }
            return unknown ? "?" : "0";
        }
        finally { FreeMibTable(table); }
    }

    // A disconnected adapter can still have a live campus session. Query only
    // for interactive device management and never include this in change events.
    private static void AddLocalMac(Dictionary<string, string> macs, string mac, string medium)
    {
        if (mac == "000000000000") return;
        string previous;
        // A shared or cloned address cannot prove one particular medium.
        macs[mac] = macs.TryGetValue(mac, out previous) && previous != medium ? "both" : medium;
    }

    private static string LocalMacs()
    {
        IntPtr table;
        if (GetIfTable2(out table) != 0 || table == IntPtr.Zero) return "";
        try
        {
            int offset = Marshal.OffsetOf(typeof(InterfaceTable), "First").ToInt32();
            int size = Marshal.SizeOf(typeof(InterfaceRow));
            int count = Marshal.ReadInt32(table);
            var macs = new Dictionary<string, string>();
            for (int index = 0; index < count; index++)
            {
                var row = (InterfaceRow)Marshal.PtrToStructure(IntPtr.Add(table, offset + index * size), typeof(InterfaceRow));
                string medium = Medium((NetworkInterfaceType)row.Type);
                if (!IsPhysicalAdapter(row) || medium == null) continue;
                if (row.AddressLength != 6) return "";
                string current = BitConverter.ToString(row.PhysicalAddress, 0, 6).Replace("-", "");
                string permanent = BitConverter.ToString(row.PermanentAddress, 0, 6).Replace("-", "");
                if (current == "000000000000" && permanent == "000000000000") return "";
                AddLocalMac(macs, current, medium);
                AddLocalMac(macs, permanent, medium);
            }
            // Keep the original M address field intact for older readers.
            return String.Join(",", macs.Keys) + "\t" + String.Join(",", macs.Values);
        }
        finally { FreeMibTable(table); }
    }

    // The route response must never authorize Wi-Fi using a stale link snapshot.
    private static string PublishWiredLink()
    {
        string state = ReadWiredLink();
        if (state != lastWiredLink)
        {
            lastWiredLink = state;
            Console.WriteLine("L\t" + state);
        }
        return state;
    }

    private delegate void NotifyCallback(IntPtr context, IntPtr row, int kind);
    [DllImport("iphlpapi.dll")]
    private static extern uint NotifyIpInterfaceChange(ushort family, NotifyCallback callback, IntPtr context, bool initial, out IntPtr handle);
    [DllImport("iphlpapi.dll")]
    private static extern uint NotifyUnicastIpAddressChange(ushort family, NotifyCallback callback, IntPtr context, bool initial, out IntPtr handle);
    [DllImport("iphlpapi.dll")]
    private static extern uint NotifyRouteChange2(ushort family, NotifyCallback callback, IntPtr context, bool initial, out IntPtr handle);
    [DllImport("iphlpapi.dll")]
    private static extern uint CancelMibChangeNotify2(IntPtr handle);
    [DllImport("iphlpapi.dll")]
    private static extern uint GetBestInterface(uint destination, out uint index);
    [StructLayout(LayoutKind.Explicit, Size = 28)]
    private struct SocketAddress
    {
        [FieldOffset(0)] public ushort Family;
        [FieldOffset(4)] public uint Address;
    }
    [StructLayout(LayoutKind.Explicit, Size = 104)]
    private struct ForwardRow
    {
        [FieldOffset(8)] public uint Index;
    }
    [DllImport("iphlpapi.dll")]
    private static extern uint GetBestRoute2(IntPtr luid, uint index, IntPtr source, ref SocketAddress destination,
        uint sortOptions, out ForwardRow route, out SocketAddress bestSource);

    private static string Encode(string value)
    {
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(value ?? ""));
    }

    private static string Medium(NetworkInterfaceType type)
    {
        switch (type)
        {
            case NetworkInterfaceType.Ethernet:
            case NetworkInterfaceType.GigabitEthernet:
            case NetworkInterfaceType.FastEthernetFx:
            case NetworkInterfaceType.FastEthernetT:
                return "wired";
            case NetworkInterfaceType.Wireless80211:
                return "wireless";
            default:
                return null;
        }
    }

    // Use WinRT's adapter-specific connected SSID. The Network List Manager
    // name can be renamed by the user (or acquire a numeric suffix).
    private static class ConnectedWifi
    {
        private static Type Connectivity(string name)
        {
            return Type.GetType("Windows.Networking.Connectivity." + name +
                ", Windows.Networking.Connectivity, ContentType=WindowsRuntime", true);
        }
        private static readonly Type Information = Connectivity("NetworkInformation");
        private static readonly Type Profile = Connectivity("ConnectionProfile");
        private static readonly Type Adapter = Connectivity("NetworkAdapter");
        private static readonly Type Wlan = Connectivity("WlanConnectionProfileDetails");

        public static string Ssid(Guid id)
        {
            var profiles = (IEnumerable)Information.GetMethod("GetConnectionProfiles").Invoke(null, null);
            string current = "";
            foreach (object profile in profiles)
            {
                if (!(bool)Profile.GetProperty("IsWlanConnectionProfile").GetValue(profile, null)) continue;
                object adapter = Profile.GetProperty("NetworkAdapter").GetValue(profile, null);
                if (adapter == null || (Guid)Adapter.GetProperty("NetworkAdapterId").GetValue(adapter, null) != id) continue;
                object details = Profile.GetProperty("WlanConnectionProfileDetails").GetValue(profile, null);
                if (details == null) continue;
                var ssid = (string)Wlan.GetMethod("GetConnectedSsid").Invoke(details, null);
                if (String.IsNullOrEmpty(ssid)) continue;
                if (current != "" && current != ssid) return "";
                current = ssid;
            }
            return current;
        }
    }

    private static string CurrentSsid(Guid id, out string issue)
    {
        issue = "unavailable";
        try
        {
            string value = ConnectedWifi.Ssid(id);
            if (!String.IsNullOrEmpty(value) && value.IndexOf('\0') < 0 && Encoding.UTF8.GetByteCount(value) <= 32)
            {
                issue = "";
                return value;
            }
        }
        catch (Exception error)
        {
            if (error.GetBaseException().HResult == unchecked((int)0x80070005)) issue = "denied";
        }
        return "";
    }

    private static Dictionary<int, string> Connected(uint preferredIndex, out string wifiIssue)
    {
        wifiIssue = "";
        var adapters = new Dictionary<Guid, NetworkInterface>();
        foreach (var adapter in NetworkInterface.GetAllNetworkInterfaces())
        {
            Guid id;
            if (adapter.OperationalStatus == OperationalStatus.Up && !IsPhoneTether(adapter.Description ?? "") &&
                Medium(adapter.NetworkInterfaceType) != null && Guid.TryParse(adapter.Id, out id))
                adapters[id] = adapter;
        }
        var rows = new Dictionary<int, string>();
        Type cls = Type.GetTypeFromCLSID(ManagerClass, true);
        object managerObject = Activator.CreateInstance(cls);
        try
        {
            var manager = (INetworkListManager)managerObject;
            var connections = manager.GetNetworkConnections();
            try
            {
                uint fetched = 0;
                INetworkConnection connection;
                while (connections.Next(1, out connection, ref fetched) == 0 && fetched == 1)
                {
                    try
                    {
                        NetworkInterface adapter;
                        Guid adapterId = connection.GetAdapterId();
                        if (!adapters.TryGetValue(adapterId, out adapter)) continue;
                        INetwork network = connection.GetNetwork();
                        try
                        {
                            Guid networkId = network.GetNetworkId();
                            var properties = adapter.GetIPProperties();
                            var ipv4 = properties.GetIPv4Properties();
                            if (networkId == Guid.Empty || ipv4 == null || (preferredIndex != 0 && ipv4.Index != preferredIndex) ||
                                !HasPhysicalLink(ipv4.Index)) continue;
                            var addresses = new List<string>();
                            foreach (var address in properties.UnicastAddresses)
                            {
                                if (address.Address.AddressFamily != AddressFamily.InterNetwork ||
                                    address.DuplicateAddressDetectionState != DuplicateAddressDetectionState.Preferred ||
                                    address.Address.ToString().StartsWith("169.254.", StringComparison.Ordinal)) continue;
                                addresses.Add(address.Address.ToString());
                            }
                            if (addresses.Count == 0) continue;
                            addresses.Sort(StringComparer.Ordinal);
                            string ssid = "";
                            bool saved = false;
                            if (adapter.NetworkInterfaceType == NetworkInterfaceType.Wireless80211)
                            {
                                string issue;
                                ssid = CurrentSsid(adapterId, out issue);
                                if (ssid == "")
                                {
                                    if (wifiIssue != "denied") wifiIssue = issue;
                                    continue;
                                }
                                // Every snapshot and pinned route needs fresh proof of an
                                // open free network, even when Windows initiated the join.
                                if (ssid == FreeSsid)
                                {
                                    issue = FreeConnectionIssue(adapterId);
                                    if (issue != "")
                                    {
                                        if (wifiIssue != "denied") wifiIssue = issue;
                                        continue;
                                    }
                                }
                                if (ssid == "WIFI-STU")
                                {
                                    bool switched;
                                    saved = IsSavedConnection(adapterId, ssid, out switched);
                                    if (switched || !HasPhysicalLink(ipv4.Index)) continue;
                                }
                            }
                            string row = String.Join(",", new[] {
                                networkId.ToString("D"), ipv4.Index.ToString(CultureInfo.InvariantCulture),
                                Medium(adapter.NetworkInterfaceType), Encode(network.GetName()),
                                String.Join(" ", addresses), Encode(ssid), ssid == FreeSsid ? "open" : saved ? "1" : "0"
                            });
                            // If Windows reports multiple network profiles for one interface,
                            // ambiguous attribution is not used for authentication.
                            if (rows.ContainsKey(ipv4.Index) && rows[ipv4.Index] != row) rows[ipv4.Index] = "";
                            else rows[ipv4.Index] = row;
                        }
                        finally { Marshal.ReleaseComObject((object)network); }
                    }
                    finally { Marshal.ReleaseComObject((object)connection); }
                }
            }
            finally { Marshal.ReleaseComObject(connections); }
        }
        finally { Marshal.ReleaseComObject(managerObject); }
        return rows;
    }

    private static void Publish()
    {
        lock (Output)
        {
            try
            {
                string issue;
                var rows = Connected(0, out issue);
                string link = PublishWiredLink();
                Console.WriteLine("S\t" + String.Join(";", rows.Values) + "\t" + link + "\t" + issue);
            }
            catch (Exception) { Console.WriteLine("E"); }
        }
    }

    private static string FindRoute(IPAddress address, uint preferredIndex, out string reason)
    {
        reason = "missing";
        uint index;
        uint destination = BitConverter.ToUInt32(address.GetAddressBytes(), 0);
        string row, issue;
        if (preferredIndex == 0)
        {
            if (GetBestInterface(destination, out index) != 0 || index == 0) return "";
            var nic = new InterfaceRow { Index = index };
            if (GetIfEntry2(ref nic) != 0) return "";
            // Distinguish an active virtual default from an unidentified or
            // disconnected physical link. Neither is itself a trusted route.
            if ((nic.Flags & HardwareInterface) == 0 && nic.OperStatus == 1)
            {
                reason = "virtual";
                return "";
            }
            return Connected(index, out issue).TryGetValue((int)index, out row) ? row : "";
        }

        var endpoint = new SocketAddress { Family = IPv4, Address = destination };
        ForwardRow route;
        SocketAddress source;
        if (GetBestRoute2(IntPtr.Zero, preferredIndex, IntPtr.Zero, ref endpoint, 0, out route, out source) != 0 ||
            route.Index != preferredIndex || source.Family != IPv4 ||
            !Connected(preferredIndex, out issue).TryGetValue((int)preferredIndex, out row) || String.IsNullOrEmpty(row)) return "";
        string[] fields = row.Split(',');
        string localAddress = new IPAddress(BitConverter.GetBytes(source.Address)).ToString();
        // Connected() already excludes phone tethering and non-physical interfaces.
        if ((fields[2] != "wireless" && fields[2] != "wired") ||
            Array.IndexOf(fields[4].Split(' '), localAddress) < 0) return "";
        fields[4] = localAddress;
        return String.Join(",", fields);
    }

    private static void Route(string id, string destination, uint preferredIndex)
    {
        lock (Output)
        {
            var row = "";
            var reason = "missing";
            try
            {
                IPAddress address;
                if (IPAddress.TryParse(destination, out address) && address.AddressFamily == AddressFamily.InterNetwork)
                    row = FindRoute(address, preferredIndex, out reason);
            }
            catch (Exception) { row = ""; }
            string link = PublishWiredLink();
            if (!String.IsNullOrEmpty(row))
            {
                string medium = row.Split(',')[2];
                if (link == "?" || (medium == "wired" && link != "1")) row = "";
                else if (medium == "wireless" && link == "1" && preferredIndex == 0)
                {
                    reason = "mismatch";
                    row = "";
                }
            }
            Console.WriteLine("R\t" + id + "\t" + row + (row == "" ? "\t" + reason : ""));
        }
    }

    // WLAN AutoConfig has its own state, including association before DHCP.
    // These structures are the native wlanapi.h layouts, not profile XML.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WlanInterface
    {
        public Guid Id;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Description;
        public uint State;
        public bool Connected { get { return State == 1 || State == 2; } }
        public bool Busy { get { return !Connected && State != 4; } }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SsidBytes
    {
        public uint Length;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public byte[] Bytes;
        public string Text()
        {
            if (Length == 0 || Length > 32) return "";
            try { return new UTF8Encoding(false, true).GetString(Bytes, 0, (int)Length); }
            catch (DecoderFallbackException) { return ""; }
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct AvailableNetwork
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Profile;
        public SsidBytes Ssid;
        public uint BssType, BssCount, Connectable, Failure, PhyCount;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 8)] public uint[] PhyTypes;
        public uint More, Quality, Security, Auth, Cipher, Flags, Reserved;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProfileInfo
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Name;
        public uint Flags;
    }

    // WLAN_CONNECTION_ATTRIBUTES, including association and security details.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct CurrentConnection
    {
        public uint State, Mode;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Profile;
        public SsidBytes Ssid;
        public uint BssType;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 6)] public byte[] Bssid;
        public uint PhyType, PhyIndex, Quality, RxRate, TxRate;
        public uint Security, OneX, Auth, Cipher;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ConnectParameters
    {
        public uint Mode;
        [MarshalAs(UnmanagedType.LPWStr)] public string Profile;
        public IntPtr Ssid, Bssids;
        public uint BssType, Flags;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Notification
    {
        public uint Source, Code;
        public Guid InterfaceId;
        public uint Size;
        public IntPtr Data;
    }

    private delegate void NotificationHandler(ref Notification notice, IntPtr context);
    [DllImport("wlanapi.dll")]
    private static extern uint WlanOpenHandle(uint version, IntPtr reserved, out uint negotiated, out IntPtr handle);
    [DllImport("wlanapi.dll")]
    private static extern uint WlanCloseHandle(IntPtr handle, IntPtr reserved);
    [DllImport("wlanapi.dll")]
    private static extern void WlanFreeMemory(IntPtr memory);
    [DllImport("wlanapi.dll")]
    private static extern uint WlanEnumInterfaces(IntPtr handle, IntPtr reserved, out IntPtr interfaces);
    [DllImport("wlanapi.dll")]
    private static extern uint WlanGetProfileList(IntPtr handle, ref Guid id, IntPtr reserved, out IntPtr profiles);
    [DllImport("wlanapi.dll")]
    private static extern uint WlanQueryInterface(IntPtr handle, ref Guid id, uint opcode, IntPtr reserved,
        out uint size, out IntPtr data, IntPtr valueType);
    [DllImport("wlanapi.dll")]
    private static extern uint WlanGetAvailableNetworkList(IntPtr handle, ref Guid id, uint flags,
        IntPtr reserved, out IntPtr networks);
    [DllImport("wlanapi.dll")]
    private static extern uint WlanRegisterNotification(IntPtr handle, uint sources, bool ignoreDuplicate,
        NotificationHandler callback, IntPtr context, IntPtr reserved, out uint previous);
    [DllImport("wlanapi.dll")]
    private static extern uint WlanScan(IntPtr handle, ref Guid id, IntPtr ssid, IntPtr ies, IntPtr reserved);
    [DllImport("wlanapi.dll")]
    private static extern uint WlanConnect(IntPtr handle, ref Guid id, ref ConnectParameters parameters, IntPtr reserved);
    [DllImport("iphlpapi.dll")]
    private static extern uint ConvertInterfaceGuidToLuid(ref Guid id, out ulong luid);

    private static readonly IntPtr None = IntPtr.Zero;
    private const string FreeSsid = "CDUTYB-WEB";
    private const uint DiscoveryUnsecure = 3;
    private static readonly Regex Dorm = new Regex(@"\A[Bb][0-9]{1,2}-[0-9]{3,4}(?:-5[Gg])?\z");
    private static bool CampusSsid(string ssid)
    {
        return ssid == "WIFI-STU" || ssid == FreeSsid || Dorm.IsMatch(ssid);
    }

    private static string WlanError(uint code)
    {
        if (code == 5 || code == 1260) return "denied";
        if (code == 0x80342002 || code == 1058 || code == 1062) return "disabled";
        if (code == 170 || code == 997) return "busy";
        return "unavailable";
    }

    private static T[] WlanList<T>(IntPtr list) where T : struct
    {
        try
        {
            int count = Marshal.ReadInt32(list);
            if (count < 0 || count > 4096) throw new InvalidOperationException();
            int stride = Marshal.SizeOf(typeof(T));
            var result = new T[count];
            for (int i = 0; i < count; i++)
                result[i] = (T)Marshal.PtrToStructure(IntPtr.Add(list, 8 + i * stride), typeof(T));
            return result;
        }
        finally { WlanFreeMemory(list); }
    }

    private static uint InterfaceIndex(Guid id)
    {
        ulong luid;
        if (ConvertInterfaceGuidToLuid(ref id, out luid) != 0) return 0;
        var row = new InterfaceRow { Luid = luid };
        if (GetIfEntry2(ref row) != 0 || row.AdapterId != id || row.AdminStatus == AdminDown ||
            !IsPhysicalAdapter(row) || row.Type != (uint)NetworkInterfaceType.Wireless80211) return 0;
        return row.Index;
    }

    private static uint Radio(IntPtr handle, Guid id)
    {
        uint size;
        IntPtr data;
        uint error = WlanQueryInterface(handle, ref id, 4, None, out size, out data, None);
        if (error != 0) return error;
        try
        {
            if (size < 4) return 13;
            int count = Marshal.ReadInt32(data);
            if (count < 1 || count > 64 || size < 4 + 12 * count) return 13;
            for (int i = 0; i < count; i++)
            {
                // WLAN_PHY_RADIO_STATE contains PHY index, software and hardware states.
                if (Marshal.ReadInt32(data, 8 + i * 12) != 2 && Marshal.ReadInt32(data, 12 + i * 12) != 2)
                    return 0;
            }
            return 0x80342002;
        }
        finally { WlanFreeMemory(data); }
    }

    private static uint QueryCurrent(IntPtr handle, Guid id, out CurrentConnection current)
    {
        current = new CurrentConnection();
        IntPtr data;
        uint size;
        uint error = WlanQueryInterface(handle, ref id, 7, None, out size, out data, None);
        if (error != 0) return error;
        try
        {
            if (size < Marshal.SizeOf(typeof(CurrentConnection))) return 13;
            current = (CurrentConnection)Marshal.PtrToStructure(data, typeof(CurrentConnection));
            return current.State == 1 ? 0u : 170u;
        }
        finally { WlanFreeMemory(data); }
    }

    private static bool Current(IntPtr handle, Guid id, out CurrentConnection current)
    {
        return QueryCurrent(handle, id, out current) == 0;
    }

    private static bool OpenInfrastructure(uint bssType, uint security, uint auth, uint cipher)
    {
        // dot11_BSS_type_infrastructure, DOT11_AUTH_ALGO_80211_OPEN, DOT11_CIPHER_ALGO_NONE.
        return bssType == 1 && security == 0 && auth == 1 && cipher == 0;
    }

    private static bool FreeConnection(CurrentConnection current)
    {
        return current.Ssid.Text() == FreeSsid && current.OneX == 0 &&
            OpenInfrastructure(current.BssType, current.Security, current.Auth, current.Cipher);
    }

    private static string FreeConnectionIssue(Guid id)
    {
        IntPtr handle = None;
        try
        {
            uint version;
            uint error = WlanOpenHandle(2, None, out version, out handle);
            if (error != 0) return WlanError(error);
            CurrentConnection current;
            error = QueryCurrent(handle, id, out current);
            if (error != 0) return WlanError(error);
            if (current.Ssid.Text() != FreeSsid) return "unavailable";
            return FreeConnection(current) ? "" : "unsafe";
        }
        finally { if (handle != None) WlanCloseHandle(handle, None); }
    }

    private static bool PersistentMode(uint mode)
    {
        // wlan_connection_mode_profile and wlan_connection_mode_auto.
        return mode == 0 || mode == 4;
    }

    private static bool IsSavedConnection(Guid id, string ssid, out bool switched)
    {
        switched = false;
        IntPtr handle = None;
        try
        {
            uint version;
            if (WlanOpenHandle(2, None, out version, out handle) != 0) return false;
            CurrentConnection current;
            if (!Current(handle, id, out current)) return false;
            // Windows may have switched networks while we were looking up the
            // connected profile. Never keep the old SSID in this case.
            switched = current.Ssid.Text() != ssid;
            if (switched || !PersistentMode(current.Mode) || String.IsNullOrEmpty(current.Profile)) return false;
            IntPtr list;
            if (WlanGetProfileList(handle, ref id, None, out list) != 0) return false;
            foreach (var profile in WlanList<ProfileInfo>(list))
                if (profile.Name == current.Profile) return true;
        }
        catch (Exception) { return false; }
        finally { if (handle != None) WlanCloseHandle(handle, None); }
        return false;
    }

    private static uint Interfaces(IntPtr handle, out WlanInterface[] items)
    {
        IntPtr list;
        uint error = WlanEnumInterfaces(handle, None, out list);
        items = error == 0 ? WlanList<WlanInterface>(list) : null;
        return error;
    }

    private static string WifiState(IntPtr handle, List<string> result)
    {
        WlanInterface[] items;
        uint error = Interfaces(handle, out items);
        if (error != 0) return WlanError(error);
        string issue = "disabled";
        foreach (var item in items)
        {
            uint index = InterfaceIndex(item.Id);
            if (index == 0 || item.State == 0) continue;
            if (!item.Connected && !item.Busy)
            {
                error = Radio(handle, item.Id);
                if (error != 0) { issue = WlanError(error); continue; }
            }
            string ssid = "";
            if (item.Connected)
            {
                string ignored;
                ssid = CurrentSsid(item.Id, out ignored);
                // The IP profile may not exist yet. Unknown is still occupied.
                CurrentConnection current;
                if (ssid == "" || ssid == FreeSsid)
                {
                    error = QueryCurrent(handle, item.Id, out current);
                    if (error != 0 && ssid == FreeSsid) return WlanError(error);
                    if (error == 0)
                    {
                        ssid = current.Ssid.Text();
                        if (ssid == FreeSsid && !FreeConnection(current)) return "unsafe";
                    }
                }
            }
            result.Add(index.ToString(CultureInfo.InvariantCulture) + "," + Encode(ssid) + "," +
                (item.Connected ? "1" : "0") + "," + (item.Busy ? "1" : "0"));
        }
        return result.Count > 0 ? "ok" : issue;
    }

    // Empty means ignore. Only a visible, connectable, open CDUTYB-WEB can
    // enter discovery mode. Never turn a missing dorm profile into permission.
    private static string CandidateKind(AvailableNetwork item)
    {
        string ssid = item.Ssid.Text();
        if (item.BssCount == 0 || !CampusSsid(ssid)) return "";
        if (ssid == FreeSsid && !OpenInfrastructure(item.BssType, item.Security, item.Auth, item.Cipher))
            return "unsafe";
        if (item.BssType != 1) return "";
        if ((item.Flags & 2) != 0 && !String.IsNullOrEmpty(item.Profile) && item.Connectable != 0)
            return "saved";
        if (ssid == FreeSsid && item.Connectable != 0 && (item.Flags & 2) == 0 && String.IsNullOrEmpty(item.Profile))
            return "open";
        return "manual";
    }

    private static uint Available(IntPtr handle, Guid id, out List<AvailableNetwork> result)
    {
        result = new List<AvailableNetwork>();
        IntPtr list;
        uint error = WlanGetAvailableNetworkList(handle, ref id, 0, None, out list);
        if (error != 0) return error;
        foreach (var item in WlanList<AvailableNetwork>(list))
        {
            if (CandidateKind(item) != "") result.Add(item);
        }
        return 0;
    }

    private sealed class ScanWait
    {
        public readonly HashSet<Guid> Pending = new HashSet<Guid>();
        public readonly HashSet<Guid> Completed = new HashSet<Guid>();

        public void OnNotice(ref Notification notice, IntPtr context)
        {
            if (notice.Source != 8 || (notice.Code != 7 && notice.Code != 8)) return;
            lock (Pending)
            {
                if (!Pending.Remove(notice.InterfaceId)) return;
                if (notice.Code == 7) Completed.Add(notice.InterfaceId);
                Monitor.PulseAll(Pending);
            }
        }
    }

    private static string WifiScan(IntPtr handle, List<string> result, NotificationHandler callback, ScanWait scan)
    {
        WlanInterface[] items;
        uint error = Interfaces(handle, out items);
        if (error != 0) return WlanError(error);
        uint previous;
        error = WlanRegisterNotification(handle, 8, false, callback, None, None, out previous);
        if (error != 0) return WlanError(error);
        string issue = "disabled";
        foreach (var item in items)
        {
            Guid id = item.Id;
            if (InterfaceIndex(id) == 0 || item.State == 0) continue;
            if (item.Busy) { issue = "busy"; continue; }
            lock (scan.Pending) scan.Pending.Add(id);
            error = WlanScan(handle, ref id, None, None, None);
            if (error != 0)
            {
                lock (scan.Pending) scan.Pending.Remove(id);
                issue = WlanError(error);
            }
            else issue = "unavailable";
        }
        Guid[] completed;
        var clock = Stopwatch.StartNew();
        lock (scan.Pending)
        {
            while (scan.Pending.Count != 0 && clock.ElapsedMilliseconds < 4000)
                Monitor.Wait(scan.Pending, Math.Max(1, 4000 - (int)clock.ElapsedMilliseconds));
            completed = new Guid[scan.Completed.Count];
            scan.Completed.CopyTo(completed);
        }
        bool success = false;
        foreach (Guid id in completed)
        {
            uint index = InterfaceIndex(id);
            if (index == 0) continue;
            List<AvailableNetwork> networks;
            error = Available(handle, id, out networks);
            if (error != 0) { issue = WlanError(error); continue; }
            success = true;
            foreach (var item in networks)
            {
                string kind = CandidateKind(item);
                string detail = kind == "saved" ? Encode(item.Profile) : "," + kind;
                result.Add(index.ToString(CultureInfo.InvariantCulture) + "," + Encode(item.Ssid.Text()) + "," + detail);
            }
        }
        return success ? "ok" : issue;
    }

    private static string Decode(string text)
    {
        return new UTF8Encoding(false, true).GetString(Convert.FromBase64String(text));
    }

    private static bool CanReplace(IntPtr handle, Guid id, uint index, string expected)
    {
        WlanInterface[] items;
        if (Interfaces(handle, out items) != 0 || InterfaceIndex(id) != index) return false;
        foreach (var item in items)
        {
            if (item.Id != id) continue;
            if (expected == "") return item.State == 4;
            CurrentConnection active;
            return item.State == 1 && Current(handle, id, out active) && active.Ssid.Text() == expected &&
                (expected != FreeSsid || FreeConnection(active));
        }
        return false;
    }

    private static bool WifiJoin(IntPtr handle, string[] parts)
    {
        uint index;
        bool discovery = parts.Length == 8 && parts[7] == "open";
        if ((!discovery && parts.Length != 7) || !UInt32.TryParse(parts[2], out index) || index == 0) return false;
        string ssid = Decode(parts[3]), profile = Decode(parts[4]), expected = Decode(parts[5]);
        if (discovery && ssid != FreeSsid) return false;
        if (!CampusSsid(ssid) || (profile.Length == 0) != discovery || profile.Length > 255 || profile.IndexOf('\0') >= 0 ||
            ssid == expected || (expected != "" && !CampusSsid(expected))) return false;
        WlanInterface[] items;
        if (Interfaces(handle, out items) != 0) return false;
        foreach (var item in items)
        {
            Guid id = item.Id;
            if (InterfaceIndex(id) != index) continue;
            List<AvailableNetwork> networks;
            if (Available(handle, id, out networks) != 0) return false;
            if (ssid == FreeSsid && networks.Exists(n => CandidateKind(n) == "unsafe" ||
                (discovery && n.Ssid.Text() == FreeSsid && CandidateKind(n) == "saved"))) return false;
            int match = networks.FindIndex(n => n.Ssid.Text() == ssid && CandidateKind(n) == (discovery ? "open" : "saved") &&
                (discovery || n.Profile == profile));
            if (match < 0) return false;
            string wire = ReadWiredLink();
            if (wire == "?" || wire != parts[6] || !CanReplace(handle, id, index, expected)) return false;
            // A single saved profile can cover several SSIDs. Pin the exact
            // DOT11_SSID returned by this adapter, including its byte length.
            IntPtr target = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(SsidBytes)));
            try
            {
                Marshal.StructureToPtr(networks[match].Ssid, target, false);
                // Discovery must use a null profile and no persistence flags.
                var parameters = new ConnectParameters { Mode = discovery ? DiscoveryUnsecure : 0u,
                    Profile = discovery ? null : profile, Ssid = target, BssType = 1, Flags = 0 };
                if (WlanConnect(handle, ref id, ref parameters, None) != 0) return false;
            }
            finally { Marshal.FreeHGlobal(target); }
            // WlanConnect only accepts a request. A new association must appear
            // on the same interface with the exact SSID, mode and security.
            var clock = Stopwatch.StartNew();
            while (clock.ElapsedMilliseconds < 12000)
            {
                Thread.Sleep(200);
                if (InterfaceIndex(id) != index) return false;
                CurrentConnection active;
                if (!Current(handle, id, out active)) continue;
                string actual = active.Ssid.Text();
                if (actual == ssid)
                {
                    if (ssid == FreeSsid && !FreeConnection(active)) return false;
                    return discovery ? active.Mode == DiscoveryUnsecure : PersistentMode(active.Mode) && active.Profile == profile;
                }
                if (actual != expected) return false;
            }
            return false;
        }
        return false;
    }

    private static int wifiRunning;
    private static void WifiCommand(string[] parts)
    {
        int id;
        if (parts.Length < 2 || !Int32.TryParse(parts[1], out id)) return;
        string prefix = parts[0] + "\t" + id.ToString(CultureInfo.InvariantCulture) + "\t";
        if (Interlocked.CompareExchange(ref wifiRunning, 1, 0) != 0)
        {
            lock (Output) Console.WriteLine(prefix + "busy");
            return;
        }
        // Never wait for a scan or association in the route request loop.
        ThreadPool.QueueUserWorkItem(delegate
        {
            var result = new List<string>();
            string status = "unavailable";
            var scan = new ScanWait();
            NotificationHandler callback = scan.OnNotice;
            IntPtr handle = None;
            try
            {
                uint version;
                uint error = WlanOpenHandle(2, None, out version, out handle);
                if (error != 0) status = WlanError(error);
                else if (parts[0] == "A") status = WifiState(handle, result);
                else if (parts[0] == "V") status = WifiScan(handle, result, callback, scan);
                else if (parts[0] == "J" && WifiJoin(handle, parts)) status = "ok";
            }
            catch (Exception) { status = "unavailable"; }
            finally
            {
                if (handle != None) WlanCloseHandle(handle, None);
                GC.KeepAlive(callback);
                Interlocked.Exchange(ref wifiRunning, 0);
            }
            lock (Output)
            {
                if (closing) return;
                Console.WriteLine(prefix + status + "\t" + String.Join(";", result));
                // The requested SSID and interface have already been confirmed.
                // Read once immediately, then reconcile delayed DHCP as usual.
                if (parts[0] == "J" && status == "ok")
                {
                    ChangeTimer.Change(0, Timeout.Infinite);
                    SettleTimer.Change(850, Timeout.Infinite);
                }
            }
        });
    }

    private static bool closing;

    [MTAThread]
    private static void Main()
    {
        IntPtr handle;
        if (NotifyIpInterfaceChange(IPv4, InterfaceChanged, IntPtr.Zero, false, out handle) == 0) Registrations.Add(handle);
        if (NotifyUnicastIpAddressChange(IPv4, Notify, IntPtr.Zero, false, out handle) == 0) Registrations.Add(handle);
        if (NotifyRouteChange2(IPv4, Notify, IntPtr.Zero, false, out handle) == 0) Registrations.Add(handle);
        object managerObject = null;
        IConnectionPoint connectionPoint = null;
        int cookie = 0;
        try
        {
            managerObject = Activator.CreateInstance(Type.GetTypeFromCLSID(ManagerClass, true));
            var events = (IConnectionPointContainer)managerObject;
            Guid eventId = typeof(INetworkConnectionEvents).GUID;
            events.FindConnectionPoint(ref eventId, out connectionPoint);
            connectionPoint.Advise(new ConnectionEvents(), out cookie);
        }
        catch (COMException) { /* IP Helper and its settled refresh remain available. */ }
        Console.WriteLine("W\t" + Registrations.Count + "\t" + (cookie != 0 ? "1" : "0"));
        Publish();
        try
        {
            string line;
            while ((line = Console.ReadLine()) != null)
            {
                string[] parts = line.Split('\t');
                if ((parts.Length == 3 || parts.Length == 4) && parts[0] == "R")
                {
                    int id;
                    uint preferredIndex = 0;
                    if (Int32.TryParse(parts[1], out id) && (parts.Length == 3 ||
                        (UInt32.TryParse(parts[3], out preferredIndex) && preferredIndex > 0)))
                        Route(parts[1], parts[2], preferredIndex);
                }
                else if (parts.Length == 2 && parts[0] == "M")
                {
                    int id;
                    if (!Int32.TryParse(parts[1], out id)) continue;
                    string macs;
                    try { macs = LocalMacs(); }
                    catch (Exception) { macs = ""; }
                    lock (Output) Console.WriteLine("M\t" + id + "\t" + macs);
                }
                else if (line == "S") Publish();
                else if (parts[0] == "A" || parts[0] == "V" || parts[0] == "J") WifiCommand(parts);
            }
        }
        finally
        {
            lock (Output) closing = true;
            if (cookie != 0) connectionPoint.Unadvise(cookie);
            if (connectionPoint != null) Marshal.ReleaseComObject(connectionPoint);
            if (managerObject != null) Marshal.ReleaseComObject(managerObject);
            foreach (var registration in Registrations) CancelMibChangeNotify2(registration);
            ChangeTimer.Dispose();
            SettleTimer.Dispose();
        }
    }
}
