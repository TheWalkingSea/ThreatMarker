var a = 1;
var b;
var c;
var d;

switch (tainted) {
  case 1:
    b = 2;
    a = b;
    break;
  case 2:
    c = 3;
    a = c;
    break;
  default:
    d = 4;
    a = d;
}

a;
b;
c;
d;