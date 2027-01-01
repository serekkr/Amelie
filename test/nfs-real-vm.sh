#!/bin/bash
# nfs-share.test.mjs against a REAL NFS server, without touching this computer: a throwaway
# virtual machine boots this PC's own kernel, sees its disk read-only, has no network card,
# serves a folder in its memory over NFS to itself and runs the test on it. No root needed.
set -e; HERE=$(cd "$(dirname "$0")" && pwd); K=$(uname -r); W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
NODE=$(readlink -f "$(command -v node)"); I=$W/i; mkdir -p $I/{proc,sys,dev,root,mod,usr/bin,usr/lib64}; ln -s usr/bin $I/bin; ln -s usr/lib64 $I/lib64; ln -s usr/bin $I/sbin; ln -s lib64 $I/usr/lib
add() { cp -L "$1" $I/usr/bin/; ldd "$1" | grep -oE '/[^ ]+' | while read l; do cp -nL "$l" $I/usr/lib64/; done; }
for b in bash mount insmod switch_root mkdir; do add "$(command -v $b)"; done
n=0; for m in 9p overlay virtio_pci 9pnet_virtio; do modprobe -S $K --show-depends $m 2>/dev/null | awk '$1=="insmod"{print $2}'; done | awk '!s[$0]++' | while read f; do n=$((n+1)); xz -dc "$f" > $I/mod/$(printf %03d $n).ko 2>/dev/null || cp "$f" $I/mod/$(printf %03d $n).ko; done
cat > $I/init <<'X'
#!/bin/bash
mount -t proc p /proc; mount -t sysfs s /sys; mount -t devtmpfs d /dev
for m in /mod/*.ko; do insmod $m 2>/dev/null; done
mkdir -p /ro /rw; mount -t 9p -o trans=virtio,version=9p2000.L,ro,msize=512000 host /ro || echo "NO DISK"
mount -t tmpfs t /rw; mkdir -p /rw/u /rw/w; mount -t overlay -o lowerdir=/ro,upperdir=/rw/u,workdir=/rw/w o /root || mount --bind /ro /root
for d in proc sys dev; do mount --move /$d /root/$d; done
exec switch_root /root /bin/bash /tmp/.amelie-nfs-vm.sh
X
chmod +x $I/init
cat > $W/go.sh <<X
export PATH=/usr/sbin:/usr/bin:$(dirname "$NODE") HOME=/run/h
mount -t tmpfs t /run; mkdir /run/repo; mount --bind $HERE/.. /run/repo; mount -t tmpfs t /tmp; mount -t tmpfs t /var/lib/nfs; mount -t tmpfs t /mnt; mkdir -p /run/h /run/srv /mnt/nas /var/lib/nfs/{rpc_pipefs,v4recovery,sm}; touch /var/lib/nfs/{etab,rmtab}
ip link set lo up; modprobe nfsd; modprobe nfsv4; mount -t nfsd nfsd /proc/fs/nfsd; chmod 777 /run/srv; echo 10 > /proc/fs/nfsd/nfsv4leasetime; echo 10 > /proc/fs/nfsd/nfsv4gracetime
exportfs -o rw,no_root_squash,insecure,fsid=0 '*:/run/srv'; rpc.mountd -N 3; rpc.nfsd -N 3 4; sleep 1
mount -t nfs4 -o soft,timeo=50 127.0.0.1:/ /mnt/nas; grep nfs4 /proc/mounts
NFS_REAL=/mnt/nas "$NODE" /run/repo/test/nfs-share.test.mjs 2>&1 | grep -E "PASS|FAIL|passed|Error"
echo "--- server switched off"; rpc.nfsd 0; cd /; T=\$SECONDS
AMELIE_TEST=1 "$NODE" -e 'const n=require("/run/repo/src/sync/nfsShare.js");n.run("/mnt/nas",["list",""]).then(()=>console.log("FAIL answered"),e=>{console.log((/connect|timed out/.test(e.message)?"PASS":"FAIL")+"  server off: "+e.message);process.exit()})'; echo "in \$((SECONDS-T)) s"
echo VM-DONE; echo o > /proc/sysrq-trigger; sleep 5
X
mkdir -p $I/root; cp $W/go.sh $I/go.sh; sed -i 's#^exec switch_root.*#mkdir -p /root/tmp; cat_() { while IFS= read -r l; do printf "%s\\n" "$l"; done; }; cat_ < /go.sh > /root/tmp/.amelie-nfs-vm.sh; exec switch_root /root /bin/bash /tmp/.amelie-nfs-vm.sh#' $I/init
(cd $I && find . | cpio -o -H newc --quiet | gzip -1) > $W/initrd
timeout ${LIMIT:-100} qemu-system-x86_64 -enable-kvm -cpu host -smp 2 -m 2048 -nic none -display none -no-reboot -serial stdio -monitor none \
  -kernel /lib/modules/$K/vmlinuz -initrd $W/initrd -append "console=ttyS0 quiet loglevel=3 selinux=0 panic=-1 rdinit=/init" \
  -virtfs local,path=/,mount_tag=host,security_model=none,readonly=on,multidevs=remap </dev/null | tr -d '\r' | tee $W/out
grep -q VM-DONE $W/out && ! grep -q '^FAIL' $W/out && grep -q passed $W/out
