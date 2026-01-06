var _value = 0;

var obj = {
  get value() {
    return _value;
  },
  set value(v) {
    _value = v;
  },
  get computed() {
    return _value * 2;
  }
};
var result1 = 0;
obj.value = 10;
var result2 = 10;
var result3 = 20;

0;
10;
20;
10;