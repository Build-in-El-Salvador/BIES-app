-- Reclassify the original directory records in place. Foreign keys and signed event references stay on the same IDs.

UPDATE directory_listings SET category = 'cafe'
WHERE type = 'PROVIDER' AND category = 'food' AND id IN (
    'cmvk190b700ip74ztqknen415',
    'cmvk1926k00jr74ztx9yhgs38',
    'cmvk194r100kv74ztevndsqj6',
    'cmvk18d8z009574ztn0idn9vb',
    'cmvk19c6m00o574ztfiziw26b'
);

UPDATE directory_listings SET category = 'bar'
WHERE type = 'PROVIDER' AND category = 'food' AND id IN (
    'cmvk181gk002h74ztdrm7yw7f',
    'cmvk19ds000p574zt1udn7998'
);

UPDATE directory_listings SET category = 'shopping'
WHERE type = 'PROVIDER' AND category = 'food' AND id IN (
    'cmvk18bsx008574ztg4dyn6jv',
    'cmvk18du8009p74zty4bb7xts',
    'cmvk188g3006x74ztny1j3dyb',
    'cmvk18ddp009d74ztjtw18jbd',
    'cmvk18839006p74ztltf89qyx',
    'cmvk18cbo008r74ztmjli8yd6',
    'cmvk18c0e008d74ztesyfg13p',
    'cmvk19dyr00pd74ztifaavk1k'
);

UPDATE directory_listings SET category = 'restaurant'
WHERE type = 'PROVIDER' AND category = 'food' AND id IN (
    'cmvk19arv00nd74zt19rx22gg',
    'cmvk18u9n00gb74ztkdnhtiet',
    'cmvk19cy600ol74ztwj0ankai',
    'cmvk18tbi00fz74zt2q4vaqh7',
    'cmvk18f8v00a574zt83mka7sm',
    'cmvk199en00mx74ztn6q37nun',
    'cmvk191fq00j574ztpqpw927u',
    'cmvk19d4w00ot74zt37fl0o62',
    'cmvk19fcy00pr74ztsayub0y0',
    'cmvk181ff002b74ztfwqt3tcl',
    'cmvk18zmz00ib74zttb790hrm',
    'cmvk194kx00kn74zt7l28wu0h',
    'cmvk19hbz00qr74zt8ks27jbj',
    'cmvk19g5p00q374ztjlj9bq7s',
    'cmvk18wms00h974ztyjw91w1n',
    'cmvk18ux200gr74ztz41f7ig4',
    'cmvk181gy002l74ztbfi7hhp5',
    'cmvk19bg700nr74ztocod7nh5',
    'cmvk19gdy00qb74zto9yhgwy0',
    'cmvk198gh00mh74zttlsxvco0',
    'cmvk18ydi00hp74ztwpbx3pz7',
    'cmvk197h300m174ztwedrq68t',
    'cmvk18z8e00i374zt51hh097v',
    'cmvk191uw00jh74zt8v5aedco',
    'cmvk1966a00ln74zt7yx9iqua',
    'cmw83m2jp006213efv70alsqg',
    'cmvk19j2t00r774ztdq9jpfki',
    'cmvk1936x00k774zt7ebt2luw',
    'cmvk195io00lb74ztugcpmpyg',
    'cmvk18ab1007p74ztcwuetqa4',
    'cmvk19kn900rn74zto3c0g5sr'
);

UPDATE directory_listings SET type = 'FARM', category = ''
WHERE type = 'PROVIDER' AND category = 'food' AND id IN (
    'cmvk18fqz00ah74ztxrg7xcvo',
    'cmvk189sf007d74ztcv6gyph0'
);
