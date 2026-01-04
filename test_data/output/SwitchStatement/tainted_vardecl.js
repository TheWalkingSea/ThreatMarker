var a = 1;

switch (tainted) {
  case 1:
    var b = 2;
    a = 2;
    break;
  case 2:
    var c = 3;
    a = 3;
    break;
  default:
    var d = 4;
    a = 4;
}

a;
b;
c;
d;