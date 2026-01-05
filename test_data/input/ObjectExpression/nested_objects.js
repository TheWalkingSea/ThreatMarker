var obj = {
    outer: {
        inner: {
            value: 42
        },
        method() {
            return 100;
        }
    },
    data: {
        x: 10,
        y: 20
    }
};

var result1 = obj.outer.inner.value;
var result2 = obj.outer.method();
var result3 = obj.data.x;
var result4 = obj.data.y;

result1;
result2;
result3;
result4;
